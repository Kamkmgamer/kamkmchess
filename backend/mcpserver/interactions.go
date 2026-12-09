package mcpserver

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/Kamkmgamer/kamkmchess/backend/ratelimit"
)

// Spectator presence is intentionally ephemeral: a watch poll is the
// heartbeat, and a viewer disappears shortly after its tab stops polling.
const (
	spectatorViewerTTL       = 12 * time.Second
	spectatorIdleRetention   = 30 * time.Minute
	maxSpectatorEvents       = 80
	maxSpectatorNameRunes    = 40
	maxSpectatorMessageRunes = 240
	maxInteractionBody       = 4 << 10
)

var spectatorViewerPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,80}$`)

// The reaction vocabulary is closed so a spectator cannot turn the reaction
// control into an unbounded text channel.
var spectatorReactions = map[string]bool{
	"👍": true, "🔥": true, "😮": true, "😂": true, "❤️": true, "👏": true, "♟️": true,
}

type spectatorEvent struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Name      string    `json:"name"`
	Text      string    `json:"text,omitempty"`
	Emoji     string    `json:"emoji,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
}

type spectatorMatch struct {
	viewers     map[string]time.Time
	events      []spectatorEvent
	lastTouched time.Time
	nextID      int
}

// spectatorStore keeps the live audience and chat of hosted games in memory,
// like the MCP sessions and armed premoves of the same endpoint.
type spectatorStore struct {
	mu      sync.Mutex
	matches map[string]*spectatorMatch
	now     func() time.Time
}

func newSpectatorStore(now func() time.Time) *spectatorStore {
	if now == nil {
		now = time.Now
	}
	return &spectatorStore{matches: map[string]*spectatorMatch{}, now: now}
}

func validSpectatorViewer(viewer string) bool {
	return spectatorViewerPattern.MatchString(viewer)
}

func cleanSpectatorText(value string, maxRunes int) string {
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, value)
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	runes := []rune(cleaned)
	if len(runes) > maxRunes {
		runes = runes[:maxRunes]
	}
	return strings.TrimSpace(string(runes))
}

func (s *spectatorStore) stateLocked(matchID string, create bool) *spectatorMatch {
	state := s.matches[matchID]
	if state == nil && create {
		state = &spectatorMatch{viewers: map[string]time.Time{}}
		s.matches[matchID] = state
	}
	return state
}

func (s *spectatorStore) pruneLocked(matchID string, state *spectatorMatch, now time.Time) {
	for viewer, seen := range state.viewers {
		if now.Sub(seen) >= spectatorViewerTTL {
			delete(state.viewers, viewer)
		}
	}
	if len(state.viewers) == 0 && len(state.events) == 0 {
		delete(s.matches, matchID)
		return
	}
	if len(state.viewers) == 0 && now.Sub(state.lastTouched) >= spectatorIdleRetention {
		delete(s.matches, matchID)
	}
}

// heartbeat marks one viewer live and answers the count after expired viewers
// are dropped. It creates no state for a malformed viewer token.
func (s *spectatorStore) heartbeat(matchID, viewer string) int {
	if !validSpectatorViewer(viewer) {
		return 0
	}
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	state := s.stateLocked(matchID, true)
	state.viewers[viewer] = now
	state.lastTouched = now
	s.pruneLocked(matchID, state, now)
	if current := s.matches[matchID]; current != nil {
		return len(current.viewers)
	}
	return 0
}

// view copies the allowlisted spectator state for the public watch payload.
func (s *spectatorStore) view(matchID string) (int, []spectatorEvent) {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	state := s.stateLocked(matchID, false)
	if state == nil {
		return 0, []spectatorEvent{}
	}
	s.pruneLocked(matchID, state, now)
	state = s.matches[matchID]
	if state == nil {
		return 0, []spectatorEvent{}
	}
	events := append([]spectatorEvent(nil), state.events...)
	return len(state.viewers), events
}

func (s *spectatorStore) post(matchID, viewer, kind, name, text, emoji string) (spectatorEvent, error) {
	if !validSpectatorViewer(viewer) {
		return spectatorEvent{}, errors.New("viewer is required")
	}
	name = cleanSpectatorText(name, maxSpectatorNameRunes)
	if name == "" {
		name = "Viewer"
	}
	text = cleanSpectatorText(text, maxSpectatorMessageRunes)
	switch kind {
	case "message":
		if text == "" {
			return spectatorEvent{}, errors.New("message is required")
		}
	case "reaction":
		if !spectatorReactions[emoji] {
			return spectatorEvent{}, errors.New("unsupported reaction")
		}
	default:
		return spectatorEvent{}, errors.New("unsupported interaction")
	}
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	state := s.stateLocked(matchID, true)
	state.nextID++
	event := spectatorEvent{
		ID:        matchID + "-spectator-" + strconv.Itoa(state.nextID),
		Kind:      kind,
		Name:      name,
		Text:      text,
		Emoji:     emoji,
		CreatedAt: now.UTC(),
	}
	state.viewers[viewer] = now
	state.lastTouched = now
	state.events = append(state.events, event)
	if len(state.events) > maxSpectatorEvents {
		state.events = append([]spectatorEvent(nil), state.events[len(state.events)-maxSpectatorEvents:]...)
	}
	s.pruneLocked(matchID, state, now)
	return event, nil
}

// postSpectatorInteraction accepts one anonymous chat message or emoji
// reaction on the same public capability as the watch read. It is deliberately
// not an MCP tool: spectators never receive a session or a seat credential.
func (s *Server) postSpectatorInteraction(w http.ResponseWriter, r *http.Request) {
	matchID := r.URL.Query().Get("watch")
	if _, ok := s.publicWatchMatch(r, matchID); !ok {
		http.NotFound(w, r)
		return
	}
	if !s.interactionPosts.Allow(ratelimit.ClientAddress(r, s.options.TrustProxy)) {
		http.Error(w, "too many spectator interactions", http.StatusTooManyRequests)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxInteractionBody+1))
	if err != nil || len(raw) > maxInteractionBody {
		http.Error(w, "request too large", http.StatusRequestEntityTooLarge)
		return
	}
	var body struct {
		Viewer string `json:"viewer"`
		Kind   string `json:"kind"`
		Name   string `json:"name"`
		Text   string `json:"text"`
		Emoji  string `json:"emoji"`
	}
	if err = json.Unmarshal(raw, &body); err != nil {
		http.Error(w, "expected a spectator interaction", http.StatusBadRequest)
		return
	}
	event, err := s.spectators.post(matchID, body.Viewer, body.Kind, body.Name, body.Text, body.Emoji)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	viewers, events := s.spectators.view(matchID)
	writeJSON(w, http.StatusOK, map[string]any{"event": event, "viewers": viewers, "interactions": events})
}
