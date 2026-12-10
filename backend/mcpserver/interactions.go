package mcpserver

import (
	"crypto/rand"
	"encoding/hex"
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
	spectatorSweepInterval   = time.Minute
	maxSpectatorEvents       = 80
	maxSpectatorNameRunes    = 40
	maxSpectatorMessageRunes = 240
	maxInteractionBody       = 4 << 10
	// The store holds at most this many games; a new one evicts the game
	// touched longest ago.
	maxSpectatorMatches = 4096
	// One game counts at most this many live viewers, and at most
	// maxViewersPerAddress of them from one client address, so a script
	// cycling viewer tokens cannot inflate the count or the memory.
	maxSpectatorViewers  = 2000
	maxViewersPerAddress = 8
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

type spectatorViewer struct {
	seen    time.Time
	address string
}

type spectatorMatch struct {
	viewers     map[string]spectatorViewer
	events      []spectatorEvent
	lastTouched time.Time
	nextID      int
}

// spectatorStore keeps the live audience and chat of hosted games in memory,
// like the MCP sessions and armed premoves of the same endpoint.
type spectatorStore struct {
	mu        sync.Mutex
	matches   map[string]*spectatorMatch
	now       func() time.Time
	lastSweep time.Time
	// epoch names this process's store. Event ids restart at 1 when the
	// process restarts, so a client compares epochs before sequence numbers.
	epoch string
}

func newSpectatorStore(now func() time.Time) *spectatorStore {
	if now == nil {
		now = time.Now
	}
	return &spectatorStore{matches: map[string]*spectatorMatch{}, now: now, lastSweep: now(), epoch: newSpectatorEpoch()}
}

func newSpectatorEpoch() string {
	var raw [6]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(raw[:])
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

func (s *spectatorStore) stateLocked(matchID string, create bool, now time.Time) *spectatorMatch {
	state := s.matches[matchID]
	if state == nil && create {
		if len(s.matches) >= maxSpectatorMatches {
			s.evictOldestLocked()
		}
		state = &spectatorMatch{viewers: map[string]spectatorViewer{}, lastTouched: now}
		s.matches[matchID] = state
	}
	return state
}

// evictOldestLocked drops the game whose spectators were touched longest ago.
func (s *spectatorStore) evictOldestLocked() {
	oldestID := ""
	var oldest time.Time
	for id, state := range s.matches {
		if oldestID == "" || state.lastTouched.Before(oldest) {
			oldestID, oldest = id, state.lastTouched
		}
	}
	delete(s.matches, oldestID)
}

func (s *spectatorStore) pruneLocked(matchID string, state *spectatorMatch, now time.Time) {
	for viewer, entry := range state.viewers {
		if now.Sub(entry.seen) >= spectatorViewerTTL {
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

// sweepLocked prunes every game at most once per sweep interval, so the chat
// of a game nobody opens again is still released after its idle retention.
func (s *spectatorStore) sweepLocked(now time.Time) {
	if now.Sub(s.lastSweep) < spectatorSweepInterval {
		return
	}
	s.lastSweep = now
	for matchID, state := range s.matches {
		s.pruneLocked(matchID, state, now)
	}
}

// admitLocked marks one viewer live. A known viewer is always refreshed; a
// new one is counted only while the game and its address have room.
func (s *spectatorStore) admitLocked(state *spectatorMatch, viewer, address string, now time.Time) {
	if _, known := state.viewers[viewer]; !known {
		if len(state.viewers) >= maxSpectatorViewers {
			return
		}
		fromAddress := 0
		for _, entry := range state.viewers {
			if entry.address == address {
				fromAddress++
			}
		}
		if fromAddress >= maxViewersPerAddress {
			return
		}
	}
	state.viewers[viewer] = spectatorViewer{seen: now, address: address}
}

// heartbeat marks one viewer live and answers the count after expired viewers
// are dropped. It creates no state for a malformed viewer token.
func (s *spectatorStore) heartbeat(matchID, viewer, address string) int {
	if !validSpectatorViewer(viewer) {
		return 0
	}
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked(now)
	state := s.stateLocked(matchID, true, now)
	// Expired viewers go first, so they do not hold their address's room.
	for id, entry := range state.viewers {
		if now.Sub(entry.seen) >= spectatorViewerTTL {
			delete(state.viewers, id)
		}
	}
	s.admitLocked(state, viewer, address, now)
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
	s.sweepLocked(now)
	state := s.stateLocked(matchID, false, now)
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

func (s *spectatorStore) post(matchID, viewer, address, kind, name, text, emoji string) (spectatorEvent, error) {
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
	s.sweepLocked(now)
	state := s.stateLocked(matchID, true, now)
	state.nextID++
	event := spectatorEvent{
		// The epoch keeps ids unique across restarts; the sequence stays last.
		ID:        matchID + "-spectator-" + s.epoch + "-" + strconv.Itoa(state.nextID),
		Kind:      kind,
		Name:      name,
		Text:      text,
		Emoji:     emoji,
		CreatedAt: now.UTC(),
	}
	s.admitLocked(state, viewer, address, now)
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
	address := ratelimit.ClientAddress(r, s.options.TrustProxy)
	if !s.interactionPosts.Allow(address) {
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
	event, err := s.spectators.post(matchID, body.Viewer, address, body.Kind, body.Name, body.Text, body.Emoji)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	viewers, events := s.spectators.view(matchID)
	writeJSON(w, http.StatusOK, map[string]any{"event": event, "viewers": viewers, "interactions": events, "spectatorEpoch": s.spectators.epoch})
}
