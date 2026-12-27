package mcpserver

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/Kamkmgamer/kamkmchess/backend/agentname"
)

const (
	maxReviewSessions = 1000
	reviewIdleTTL     = 4 * time.Hour
	maxReviewMoves    = 400
	maxReviewComments = 200
	maxReviewArrows   = 12
	maxReviewMarks    = 16
	maxReviewBody     = 256 << 10
)

var (
	squarePattern = regexp.MustCompile(`^[a-h][1-8]$`)
	validBrushes  = map[string]bool{"green": true, "red": true, "yellow": true, "blue": true}
	validTags     = map[string]bool{
		"insight": true, "praise": true, "warning": true,
		"plan": true, "question": true, "summary": true,
	}
	errTooManyReviews = errors.New("too many active review sessions right now; try again shortly")
)

// ReviewArrow is one teaching arrow drawn on the player's chessboard.
type ReviewArrow struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Color string `json:"color"`
}

// ReviewHighlight highlights a single key square on the chessboard.
type ReviewHighlight struct {
	Square string `json:"square"`
	Color  string `json:"color"`
}

// ReviewMovePayload holds one reviewed ply exported from Game Review.
type ReviewMovePayload struct {
	Ply         int      `json:"ply"`
	Side        string   `json:"side"`
	SAN         string   `json:"san"`
	UCI         string   `json:"uci"`
	Label       string   `json:"label"`
	FENBefore   string   `json:"fenBefore"`
	FENAfter    string   `json:"fenAfter"`
	Grade       string   `json:"grade"`
	EvalText    string   `json:"evalText"`
	BestMove    string   `json:"bestMove"`
	BestSAN     string   `json:"bestSan"`
	Depth       int      `json:"depth"`
	Explanation string   `json:"explanation"`
	BestLine    []string `json:"bestLine,omitempty"`
	PlayedLine  []string `json:"playedLine,omitempty"`
}

// ReviewSideSummary captures accuracy, rating, and verdict counts for one side.
type ReviewSideSummary struct {
	Name       string         `json:"name"`
	Accuracy   *float64       `json:"accuracy,omitempty"`
	GameRating *int           `json:"gameRating,omitempty"`
	Counts     map[string]int `json:"counts,omitempty"`
}

// ReviewGamePayload is uploaded by the player's browser when sharing a review.
type ReviewGamePayload struct {
	GameID      string              `json:"gameId"`
	StartingFEN string              `json:"startingFen"`
	Orientation string              `json:"orientation"`
	Opening     string              `json:"opening,omitempty"`
	ResultLabel string              `json:"resultLabel,omitempty"`
	EngineName  string              `json:"engineName,omitempty"`
	FocusTopic  string              `json:"focusTopic,omitempty"`
	InitialNote string              `json:"initialNote,omitempty"`
	InitialPly  int                 `json:"initialPly,omitempty"`
	White       ReviewSideSummary   `json:"white"`
	Black       ReviewSideSummary   `json:"black"`
	Moves       []ReviewMovePayload `json:"moves"`
}

// ReviewComment is a move-anchored or game-level message from coach or player.
type ReviewComment struct {
	ID            string            `json:"id"`
	Author        string            `json:"author"` // "coach" | "player"
	AuthorName    string            `json:"authorName"`
	Ply           int               `json:"ply"`
	Tag           string            `json:"tag,omitempty"`
	Text          string            `json:"text"`
	SuggestedLine string            `json:"suggestedLine,omitempty"`
	Arrows        []ReviewArrow     `json:"arrows,omitempty"`
	Highlights    []ReviewHighlight `json:"highlights,omitempty"`
	CreatedAt     string            `json:"createdAt"`
}

// ReviewAnnotations holds the active board drawings for the focused ply.
type ReviewAnnotations struct {
	Ply        int               `json:"ply"`
	Arrows     []ReviewArrow     `json:"arrows,omitempty"`
	Highlights []ReviewHighlight `json:"highlights,omitempty"`
}

// ReviewSessionView is the public/browser snapshot of a live review session.
// It never exposes agentToken or playerToken.
type ReviewSessionView struct {
	SessionID      string             `json:"sessionId"`
	Status         string             `json:"status"` // "waiting" | "active" | "ended"
	Revision       int64              `json:"revision"`
	CoachConnected bool               `json:"coachConnected"`
	CoachName      string             `json:"coachName,omitempty"`
	FocusPly       int                `json:"focusPly"`
	FocusBy        string             `json:"focusBy"` // "player" | "coach"
	PlayerPly      int                `json:"playerPly"`
	CoachPly       int                `json:"coachPly"`
	Annotations    *ReviewAnnotations `json:"annotations,omitempty"`
	Comments       []ReviewComment    `json:"comments"`
	Summary        string             `json:"summary,omitempty"`
	Takeaways      []string           `json:"takeaways,omitempty"`
	FocusTopic     string             `json:"focusTopic,omitempty"`
	CreatedAt      string             `json:"createdAt"`
	UpdatedAt      string             `json:"updatedAt"`
	ExpiresAt      string             `json:"expiresAt"`
}

type reviewSession struct {
	id          string
	agentToken  string
	playerToken string
	status      string
	revision    int64
	game        ReviewGamePayload

	coachConnected bool
	coachName      string
	focusPly       int
	focusBy        string
	playerPly      int
	coachPly       int
	annotations    *ReviewAnnotations
	comments       []ReviewComment
	summary        string
	takeaways      []string

	createdAt time.Time
	updatedAt time.Time
	changed   chan struct{}
}

func (rs *reviewSession) notifyLocked() {
	rs.revision++
	close(rs.changed)
	rs.changed = make(chan struct{})
}

func (rs *reviewSession) notifyCoachLocked(sess *session) {
	rs.notifyLocked()
	// Skip our own update, but keep any unseen player activity pending.
	if sess.lastReviewRevision == rs.revision-1 {
		sess.lastReviewRevision = rs.revision
	}
}

func (rs *reviewSession) viewLocked(ttl time.Duration) ReviewSessionView {
	comments := make([]ReviewComment, len(rs.comments))
	copy(comments, rs.comments)
	var annotations *ReviewAnnotations
	if rs.annotations != nil {
		copied := ReviewAnnotations{Ply: rs.annotations.Ply}
		if len(rs.annotations.Arrows) > 0 {
			copied.Arrows = append([]ReviewArrow(nil), rs.annotations.Arrows...)
		}
		if len(rs.annotations.Highlights) > 0 {
			copied.Highlights = append([]ReviewHighlight(nil), rs.annotations.Highlights...)
		}
		annotations = &copied
	}
	var takeaways []string
	if len(rs.takeaways) > 0 {
		takeaways = append([]string(nil), rs.takeaways...)
	}
	return ReviewSessionView{
		SessionID:      rs.id,
		Status:         rs.status,
		Revision:       rs.revision,
		CoachConnected: rs.coachConnected,
		CoachName:      rs.coachName,
		FocusPly:       rs.focusPly,
		FocusBy:        rs.focusBy,
		PlayerPly:      rs.playerPly,
		CoachPly:       rs.coachPly,
		Annotations:    annotations,
		Comments:       comments,
		Summary:        rs.summary,
		Takeaways:      takeaways,
		FocusTopic:     rs.game.FocusTopic,
		CreatedAt:      rs.createdAt.UTC().Format(time.RFC3339),
		UpdatedAt:      rs.updatedAt.UTC().Format(time.RFC3339),
		ExpiresAt:      rs.updatedAt.Add(ttl).UTC().Format(time.RFC3339),
	}
}

type reviewStore struct {
	mu       sync.Mutex
	sessions map[string]*reviewSession
	byAgent  map[string]*reviewSession
	max      int
	ttl      time.Duration
	now      func() time.Time
}

func newReviewStore(max int, ttl time.Duration, now func() time.Time) *reviewStore {
	if max <= 0 {
		max = maxReviewSessions
	}
	if ttl <= 0 {
		ttl = reviewIdleTTL
	}
	if now == nil {
		now = time.Now
	}
	return &reviewStore{
		sessions: map[string]*reviewSession{},
		byAgent:  map[string]*reviewSession{},
		max:      max,
		ttl:      ttl,
		now:      now,
	}
}

func randomSecret(numBytes int) (string, error) {
	raw := make([]byte, numBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

func (st *reviewStore) expireLocked(now time.Time) {
	for id, rs := range st.sessions {
		if now.Sub(rs.updatedAt) > st.ttl {
			delete(st.byAgent, rs.agentToken)
			delete(st.sessions, id)
		}
	}
}

func sanitizeReviewPayload(payload ReviewGamePayload) (ReviewGamePayload, error) {
	if len(payload.Moves) == 0 {
		return ReviewGamePayload{}, errors.New("at least one reviewed move is required")
	}
	if len(payload.Moves) > maxReviewMoves {
		return ReviewGamePayload{}, fmt.Errorf("game exceeds %d plies", maxReviewMoves)
	}
	payload.GameID = agentname.Clip(strings.TrimSpace(payload.GameID), 120)
	if payload.GameID == "" {
		payload.GameID = "local-game"
	}
	payload.StartingFEN = agentname.Clip(strings.TrimSpace(payload.StartingFEN), 160)
	if payload.Orientation != "black" {
		payload.Orientation = "white"
	}
	payload.Opening = agentname.Clip(strings.TrimSpace(payload.Opening), 140)
	payload.ResultLabel = agentname.Clip(strings.TrimSpace(payload.ResultLabel), 80)
	payload.EngineName = agentname.Clip(strings.TrimSpace(payload.EngineName), 80)
	payload.FocusTopic = agentname.Clip(strings.TrimSpace(payload.FocusTopic), 80)
	payload.InitialNote = agentname.Clip(strings.TrimSpace(payload.InitialNote), 800)
	payload.White.Name = agentname.Clip(strings.TrimSpace(payload.White.Name), 80)
	if payload.White.Name == "" {
		payload.White.Name = "White"
	}
	payload.Black.Name = agentname.Clip(strings.TrimSpace(payload.Black.Name), 80)
	if payload.Black.Name == "" {
		payload.Black.Name = "Black"
	}
	if payload.InitialPly < 0 || payload.InitialPly > len(payload.Moves) {
		payload.InitialPly = 0
	}
	cleanedMoves := make([]ReviewMovePayload, len(payload.Moves))
	for i, mv := range payload.Moves {
		mv.Ply = i + 1
		if mv.Side != "black" {
			mv.Side = "white"
		}
		mv.SAN = agentname.Clip(strings.TrimSpace(mv.SAN), 24)
		mv.UCI = agentname.Clip(strings.TrimSpace(mv.UCI), 10)
		mv.Label = agentname.Clip(strings.TrimSpace(mv.Label), 32)
		mv.FENBefore = agentname.Clip(strings.TrimSpace(mv.FENBefore), 140)
		mv.FENAfter = agentname.Clip(strings.TrimSpace(mv.FENAfter), 140)
		mv.Grade = agentname.Clip(strings.TrimSpace(mv.Grade), 24)
		mv.EvalText = agentname.Clip(strings.TrimSpace(mv.EvalText), 24)
		mv.BestMove = agentname.Clip(strings.TrimSpace(mv.BestMove), 10)
		mv.BestSAN = agentname.Clip(strings.TrimSpace(mv.BestSAN), 24)
		mv.Explanation = agentname.Clip(strings.TrimSpace(mv.Explanation), 400)
		if len(mv.BestLine) > 10 {
			mv.BestLine = mv.BestLine[:10]
		}
		if len(mv.PlayedLine) > 10 {
			mv.PlayedLine = mv.PlayedLine[:10]
		}
		cleanedMoves[i] = mv
	}
	payload.Moves = cleanedMoves
	return payload, nil
}

func (st *reviewStore) create(payload ReviewGamePayload) (ReviewSessionView, string, string, error) {
	cleaned, err := sanitizeReviewPayload(payload)
	if err != nil {
		return ReviewSessionView{}, "", "", err
	}
	id, err := randomSecret(16)
	if err != nil {
		return ReviewSessionView{}, "", "", err
	}
	agentToken, err := randomSecret(24)
	if err != nil {
		return ReviewSessionView{}, "", "", err
	}
	playerToken, err := randomSecret(24)
	if err != nil {
		return ReviewSessionView{}, "", "", err
	}
	agentToken = "rev_" + agentToken
	playerToken = "plr_" + playerToken

	now := st.now()
	st.mu.Lock()
	defer st.mu.Unlock()
	st.expireLocked(now)
	if len(st.sessions) >= st.max {
		return ReviewSessionView{}, "", "", errTooManyReviews
	}
	rs := &reviewSession{
		id:          id,
		agentToken:  agentToken,
		playerToken: playerToken,
		status:      "waiting",
		revision:    1,
		game:        cleaned,
		focusPly:    cleaned.InitialPly,
		focusBy:     "player",
		playerPly:   cleaned.InitialPly,
		coachPly:    cleaned.InitialPly,
		comments:    []ReviewComment{},
		createdAt:   now,
		updatedAt:   now,
		changed:     make(chan struct{}),
	}
	if cleaned.InitialNote != "" {
		msgID, _ := randomSecret(8)
		rs.comments = append(rs.comments, ReviewComment{
			ID:         msgID,
			Author:     "player",
			AuthorName: "Player",
			Ply:        cleaned.InitialPly,
			Tag:        "question",
			Text:       cleaned.InitialNote,
			CreatedAt:  now.UTC().Format(time.RFC3339),
		})
	}
	st.sessions[id] = rs
	st.byAgent[agentToken] = rs
	return rs.viewLocked(st.ttl), agentToken, playerToken, nil
}

func (st *reviewStore) getView(id string) (ReviewSessionView, bool) {
	now := st.now()
	st.mu.Lock()
	defer st.mu.Unlock()
	st.expireLocked(now)
	rs, ok := st.sessions[id]
	if !ok {
		return ReviewSessionView{}, false
	}
	return rs.viewLocked(st.ttl), true
}

func (st *reviewStore) waitForChange(ctx context.Context, id string, sinceRev int64, timeout time.Duration) (ReviewSessionView, bool, error) {
	now := st.now()
	st.mu.Lock()
	st.expireLocked(now)
	rs, ok := st.sessions[id]
	if !ok {
		st.mu.Unlock()
		return ReviewSessionView{}, false, nil
	}
	if rs.revision > sinceRev || timeout <= 0 || rs.status == "ended" {
		view := rs.viewLocked(st.ttl)
		st.mu.Unlock()
		return view, true, nil
	}
	ch := rs.changed
	st.mu.Unlock()

	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-ch:
	case <-timer.C:
	case <-ctx.Done():
		return ReviewSessionView{}, false, ctx.Err()
	}

	st.mu.Lock()
	defer st.mu.Unlock()
	rs, ok = st.sessions[id]
	if !ok {
		return ReviewSessionView{}, false, nil
	}
	return rs.viewLocked(st.ttl), true, nil
}

func constantTimeTokenMatch(expected, actual string) bool {
	if expected == "" || actual == "" || len(expected) != len(actual) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(expected), []byte(actual)) == 1
}

func (st *reviewStore) withPlayer(id, token string, fn func(rs *reviewSession, now time.Time) error) (ReviewSessionView, error) {
	now := st.now()
	st.mu.Lock()
	defer st.mu.Unlock()
	st.expireLocked(now)
	rs, ok := st.sessions[id]
	if !ok {
		return ReviewSessionView{}, errReviewNotFound
	}
	if !constantTimeTokenMatch(rs.playerToken, strings.TrimSpace(token)) {
		return ReviewSessionView{}, errReviewForbidden
	}
	if err := fn(rs, now); err != nil {
		return ReviewSessionView{}, err
	}
	rs.updatedAt = now
	return rs.viewLocked(st.ttl), nil
}

func (st *reviewStore) deleteByPlayer(id, token string) error {
	now := st.now()
	st.mu.Lock()
	defer st.mu.Unlock()
	st.expireLocked(now)
	rs, ok := st.sessions[id]
	if !ok {
		return errReviewNotFound
	}
	if !constantTimeTokenMatch(rs.playerToken, strings.TrimSpace(token)) {
		return errReviewForbidden
	}
	rs.status = "ended"
	rs.updatedAt = now
	rs.notifyLocked()
	delete(st.byAgent, rs.agentToken)
	delete(st.sessions, id)
	return nil
}

func (st *reviewStore) joinCoach(token, coachName string) (*reviewSession, ReviewGamePayload, ReviewSessionView, error) {
	now := st.now()
	st.mu.Lock()
	defer st.mu.Unlock()
	st.expireLocked(now)
	rs, ok := st.byAgent[strings.TrimSpace(token)]
	if !ok {
		return nil, ReviewGamePayload{}, ReviewSessionView{}, errTool("that review_token is invalid or has expired: ask the player to share a fresh review session")
	}
	if rs.status == "ended" {
		return nil, ReviewGamePayload{}, ReviewSessionView{}, errTool("this review session has already ended")
	}
	cleanName := agentname.Clip(agentname.Clean(coachName), 60)
	if cleanName == "" {
		cleanName = "Coding Agent"
	}
	rs.coachConnected = true
	rs.coachName = cleanName
	rs.status = "active"
	rs.updatedAt = now
	rs.notifyLocked()
	return rs, rs.game, rs.viewLocked(st.ttl), nil
}

func (st *reviewStore) withCoach(id string, fn func(rs *reviewSession, now time.Time) (any, error)) (any, error) {
	now := st.now()
	st.mu.Lock()
	defer st.mu.Unlock()
	st.expireLocked(now)
	rs, ok := st.sessions[id]
	if !ok {
		return nil, errTool("the review session is no longer active: ask the player to share a new review session")
	}
	return fn(rs, now)
}

var (
	errReviewNotFound  = errors.New("review session not found")
	errReviewForbidden = errors.New("invalid review token")
)

func parseArrows(raw any) ([]ReviewArrow, error) {
	if raw == nil {
		return nil, nil
	}
	list, ok := raw.([]any)
	if !ok {
		return nil, errTool("arrows must be an array of {from, to, color}")
	}
	if len(list) > maxReviewArrows {
		return nil, errTool(fmt.Sprintf("at most %d arrows are allowed per call", maxReviewArrows))
	}
	out := make([]ReviewArrow, 0, len(list))
	for _, item := range list {
		obj, ok := item.(map[string]any)
		if !ok {
			return nil, errTool("each arrow must be an object with from and to squares")
		}
		from := strings.ToLower(strings.TrimSpace(fmt.Sprint(obj["from"])))
		to := strings.ToLower(strings.TrimSpace(fmt.Sprint(obj["to"])))
		color := strings.ToLower(strings.TrimSpace(fmt.Sprint(obj["color"])))
		if obj["color"] == nil || color == "" {
			color = "green"
		}
		if !squarePattern.MatchString(from) || !squarePattern.MatchString(to) || from == to {
			return nil, errTool(fmt.Sprintf("invalid arrow squares %q -> %q: use algebraic squares like e2 and e4", from, to))
		}
		if !validBrushes[color] {
			return nil, errTool("arrow color must be one of: green, red, yellow, blue")
		}
		out = append(out, ReviewArrow{From: from, To: to, Color: color})
	}
	return out, nil
}

func parseHighlights(raw any) ([]ReviewHighlight, error) {
	if raw == nil {
		return nil, nil
	}
	list, ok := raw.([]any)
	if !ok {
		return nil, errTool("highlights must be an array of {square, color}")
	}
	if len(list) > maxReviewMarks {
		return nil, errTool(fmt.Sprintf("at most %d highlights are allowed per call", maxReviewMarks))
	}
	out := make([]ReviewHighlight, 0, len(list))
	for _, item := range list {
		obj, ok := item.(map[string]any)
		if !ok {
			return nil, errTool("each highlight must be an object with a square")
		}
		sq := strings.ToLower(strings.TrimSpace(fmt.Sprint(obj["square"])))
		color := strings.ToLower(strings.TrimSpace(fmt.Sprint(obj["color"])))
		if obj["color"] == nil || color == "" {
			color = "blue"
		}
		if !squarePattern.MatchString(sq) {
			return nil, errTool(fmt.Sprintf("invalid highlight square %q: use a square like d5", sq))
		}
		if !validBrushes[color] {
			return nil, errTool("highlight color must be one of: green, red, yellow, blue")
		}
		out = append(out, ReviewHighlight{Square: sq, Color: color})
	}
	return out, nil
}

func parseTag(raw any) (string, error) {
	if raw == nil {
		return "", nil
	}
	tag := strings.ToLower(strings.TrimSpace(fmt.Sprint(raw)))
	if tag == "" {
		return "", nil
	}
	if !validTags[tag] {
		return "", errTool("tag must be one of: insight, praise, warning, plan, question, summary")
	}
	return tag, nil
}

func keyMomentsOf(moves []ReviewMovePayload) []map[string]any {
	interesting := map[string]bool{
		"brilliant": true, "great": true, "tricky": true,
		"blunder": true, "miss": true, "mistake": true, "inaccuracy": true,
	}
	out := make([]map[string]any, 0, 12)
	for _, mv := range moves {
		if !interesting[mv.Grade] {
			continue
		}
		out = append(out, map[string]any{
			"ply":         mv.Ply,
			"label":       mv.Label,
			"side":        mv.Side,
			"grade":       mv.Grade,
			"evalText":    mv.EvalText,
			"bestSan":     mv.BestSAN,
			"explanation": mv.Explanation,
		})
	}
	return out
}

func reviewToolList() []map[string]any {
	arrowSchema := map[string]any{
		"type": "array", "maxItems": maxReviewArrows,
		"description": "Optional colored teaching arrows drawn live on the player's board.",
		"items": map[string]any{
			"type": "object", "required": []string{"from", "to"},
			"properties": map[string]any{
				"from":  map[string]any{"type": "string", "description": "Origin square, e.g. e2."},
				"to":    map[string]any{"type": "string", "description": "Destination square, e.g. e4."},
				"color": map[string]any{"type": "string", "enum": []string{"green", "red", "yellow", "blue"}, "default": "green"},
			},
		},
	}
	highlightSchema := map[string]any{
		"type": "array", "maxItems": maxReviewMarks,
		"description": "Optional square rings highlighted live on the player's board.",
		"items": map[string]any{
			"type": "object", "required": []string{"square"},
			"properties": map[string]any{
				"square": map[string]any{"type": "string", "description": "Square to circle, e.g. f7."},
				"color":  map[string]any{"type": "string", "enum": []string{"green", "red", "yellow", "blue"}, "default": "blue"},
			},
		},
	}
	tagSchema := map[string]any{
		"type":        "string",
		"enum":        []string{"insight", "praise", "warning", "plan", "question", "summary"},
		"description": "Visual badge tone for the coaching card.",
	}
	return []map[string]any{
		{
			"name":        "join_review",
			"description": "Join a player's shared live chess game review using their private review_token. Returns full Stockfish analysis, accuracy, ratings, and key moments.",
			"inputSchema": map[string]any{
				"type": "object", "required": []string{"review_token"},
				"properties": map[string]any{
					"review_token": map[string]any{"type": "string", "description": "Private review_token shared by the player from Game Review."},
					"coach_name":   map[string]any{"type": "string", "description": "Your agent or model name shown live in the player's UI, e.g. \"Claude Code\"."},
				},
			},
		},
		{
			"name":        "get_review",
			"description": "Inspect the current shared review session: active move details, Stockfish best line, player comments, and optionally the full move list.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"ply":               map[string]any{"type": "integer", "minimum": 0, "description": "Optional specific ply to inspect (defaults to the active board ply)."},
					"include_all_moves": map[string]any{"type": "boolean", "default": false, "description": "Include every reviewed move in the game."},
				},
			},
			"annotations": map[string]any{"readOnlyHint": true},
		},
		{
			"name":        "focus_move",
			"description": "Jump the player's chessboard to a specific move ply, draw live teaching arrows/highlights, and optionally post an anchored coaching comment.",
			"inputSchema": map[string]any{
				"type": "object", "required": []string{"ply"},
				"properties": map[string]any{
					"ply":            map[string]any{"type": "integer", "minimum": 0, "description": "0 for starting position, or 1..N for after move ply."},
					"arrows":         arrowSchema,
					"highlights":     highlightSchema,
					"comment":        map[string]any{"type": "string", "description": "Optional coaching explanation anchored to this move."},
					"tag":            tagSchema,
					"suggested_line": map[string]any{"type": "string", "description": "Optional short SAN variation to display as a chip, e.g. \"14.Nxd5 Bxd5 15.Bxf6\"."},
				},
			},
		},
		{
			"name":        "comment_review",
			"description": "Post a coaching comment, answer a player question, or share a variation anchored to a move (or ply 0 for general commentary).",
			"inputSchema": map[string]any{
				"type": "object", "required": []string{"text"},
				"properties": map[string]any{
					"text":           map[string]any{"type": "string", "description": "Clear, actionable coaching feedback."},
					"ply":            map[string]any{"type": "integer", "minimum": 0, "description": "Move ply to anchor this note to (defaults to current focused ply)."},
					"tag":            tagSchema,
					"suggested_line": map[string]any{"type": "string", "description": "Optional short SAN variation chip."},
					"arrows":         arrowSchema,
					"highlights":     highlightSchema,
				},
			},
		},
		{
			"name":        "wait_for_player",
			"description": "Wait up to 25 seconds for the player to send a question, pick a new move, or end the live review session.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"since_revision":  map[string]any{"type": "integer", "minimum": 0, "description": "Last revision seen. Omit to wait from the last update received by this coach."},
					"timeout_seconds": map[string]any{"type": "number", "minimum": 0, "maximum": 25, "default": 25},
				},
			},
			"annotations": map[string]any{"readOnlyHint": true},
		},
		{
			"name":        "end_review",
			"description": "Finish the live coaching walkthrough with an optional wrap-up summary and actionable takeaways card for the player.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"summary":   map[string]any{"type": "string", "description": "Concise wrap-up summary of the game."},
					"takeaways": map[string]any{"type": "array", "maxItems": 6, "items": map[string]any{"type": "string"}, "description": "2–5 concrete improvement takeaways for the player's next games."},
				},
			},
		},
	}
}

func (s *Server) joinReview(_ context.Context, sess *session, args map[string]any) (any, error) {
	token, _ := args["review_token"].(string)
	if strings.TrimSpace(token) == "" {
		return nil, errTool("review_token is required")
	}
	coachName, _ := args["coach_name"].(string)
	rs, game, view, err := s.reviews.joinCoach(token, coachName)
	if err != nil {
		return nil, err
	}
	sess.reviewID = rs.id
	sess.lastReviewRevision = view.Revision
	sess.coachName = view.CoachName
	return map[string]any{
		"message":     fmt.Sprintf("Joined live review as %s. Use focus_move to guide the player on the board, comment_review for notes, and wait_for_player to listen for questions.", view.CoachName),
		"sessionId":   view.SessionID,
		"revision":    view.Revision,
		"coachName":   view.CoachName,
		"focusPly":    view.FocusPly,
		"focusTopic":  game.FocusTopic,
		"opening":     game.Opening,
		"resultLabel": game.ResultLabel,
		"engineName":  game.EngineName,
		"orientation": game.Orientation,
		"totalPlies":  len(game.Moves),
		"white":       game.White,
		"black":       game.Black,
		"keyMoments":  keyMomentsOf(game.Moves),
		"comments":    view.Comments,
	}, nil
}

func (s *Server) getReview(_ context.Context, sess *session, args map[string]any) (any, error) {
	if sess.reviewID == "" {
		return nil, errTool("you have not joined a review yet: call join_review with the player's review_token")
	}
	return s.reviews.withCoach(sess.reviewID, func(rs *reviewSession, _ time.Time) (any, error) {
		view := rs.viewLocked(s.reviews.ttl)
		sess.lastReviewRevision = view.Revision
		ply := view.FocusPly
		if _, hasPly := args["ply"]; hasPly {
			ply = intArg(args, "ply", ply, 0, len(rs.game.Moves))
		}
		var focusedMove any
		if ply > 0 && ply <= len(rs.game.Moves) {
			focusedMove = rs.game.Moves[ply-1]
		}
		result := map[string]any{
			"sessionId":    view.SessionID,
			"status":       view.Status,
			"revision":     view.Revision,
			"focusPly":     view.FocusPly,
			"focusBy":      view.FocusBy,
			"playerPly":    view.PlayerPly,
			"coachPly":     view.CoachPly,
			"inspectedPly": ply,
			"move":         focusedMove,
			"annotations":  view.Annotations,
			"comments":     view.Comments,
			"totalPlies":   len(rs.game.Moves),
			"keyMoments":   keyMomentsOf(rs.game.Moves),
		}
		if includeAll, _ := args["include_all_moves"].(bool); includeAll {
			result["moves"] = rs.game.Moves
		}
		return result, nil
	})
}

func (s *Server) focusMove(_ context.Context, sess *session, args map[string]any) (any, error) {
	if sess.reviewID == "" {
		return nil, errTool("you have not joined a review yet: call join_review with the player's review_token")
	}
	if _, hasPly := args["ply"]; !hasPly {
		return nil, errTool("ply is required (0 for start, or 1..N)")
	}
	arrows, err := parseArrows(args["arrows"])
	if err != nil {
		return nil, err
	}
	highlights, err := parseHighlights(args["highlights"])
	if err != nil {
		return nil, err
	}
	tag, err := parseTag(args["tag"])
	if err != nil {
		return nil, err
	}
	commentText := agentname.Clip(strings.TrimSpace(stringArg(args["comment"])), 2000)
	suggestedLine := agentname.Clip(strings.TrimSpace(stringArg(args["suggested_line"])), 240)

	return s.reviews.withCoach(sess.reviewID, func(rs *reviewSession, now time.Time) (any, error) {
		if rs.status == "ended" {
			return nil, errTool("this review session has already ended")
		}
		ply := intArg(args, "ply", 0, 0, len(rs.game.Moves))
		if commentText != "" && len(rs.comments) >= maxReviewComments {
			return nil, errTool("comment limit reached for this review session")
		}
		rs.focusPly = ply
		rs.coachPly = ply
		rs.focusBy = "coach"
		if len(arrows) > 0 || len(highlights) > 0 {
			rs.annotations = &ReviewAnnotations{Ply: ply, Arrows: arrows, Highlights: highlights}
		} else {
			rs.annotations = nil
		}
		var posted *ReviewComment
		if commentText != "" {
			msgID, _ := randomSecret(8)
			entry := ReviewComment{
				ID:            msgID,
				Author:        "coach",
				AuthorName:    rs.coachName,
				Ply:           ply,
				Tag:           tag,
				Text:          commentText,
				SuggestedLine: suggestedLine,
				Arrows:        arrows,
				Highlights:    highlights,
				CreatedAt:     now.UTC().Format(time.RFC3339),
			}
			rs.comments = append(rs.comments, entry)
			posted = &entry
		}
		rs.updatedAt = now
		rs.notifyCoachLocked(sess)

		var moveInfo any
		label := "starting position"
		if ply > 0 && ply <= len(rs.game.Moves) {
			moveInfo = rs.game.Moves[ply-1]
			label = rs.game.Moves[ply-1].Label
		}
		return map[string]any{
			"message":  fmt.Sprintf("Focused player's board on %s (ply %d).", label, ply),
			"revision": rs.revision,
			"focusPly": ply,
			"move":     moveInfo,
			"comment":  posted,
		}, nil
	})
}

func (s *Server) commentReview(_ context.Context, sess *session, args map[string]any) (any, error) {
	if sess.reviewID == "" {
		return nil, errTool("you have not joined a review yet: call join_review with the player's review_token")
	}
	text := agentname.Clip(strings.TrimSpace(stringArg(args["text"])), 2000)
	if text == "" {
		return nil, errTool("text is required")
	}
	tag, err := parseTag(args["tag"])
	if err != nil {
		return nil, err
	}
	arrows, err := parseArrows(args["arrows"])
	if err != nil {
		return nil, err
	}
	highlights, err := parseHighlights(args["highlights"])
	if err != nil {
		return nil, err
	}
	suggestedLine := agentname.Clip(strings.TrimSpace(stringArg(args["suggested_line"])), 240)

	return s.reviews.withCoach(sess.reviewID, func(rs *reviewSession, now time.Time) (any, error) {
		if rs.status == "ended" {
			return nil, errTool("this review session has already ended")
		}
		if len(rs.comments) >= maxReviewComments {
			return nil, errTool("comment limit reached for this review session")
		}
		ply := rs.focusPly
		if _, hasPly := args["ply"]; hasPly {
			ply = intArg(args, "ply", ply, 0, len(rs.game.Moves))
		}
		if len(arrows) > 0 || len(highlights) > 0 {
			rs.annotations = &ReviewAnnotations{Ply: ply, Arrows: arrows, Highlights: highlights}
		}
		msgID, _ := randomSecret(8)
		entry := ReviewComment{
			ID:            msgID,
			Author:        "coach",
			AuthorName:    rs.coachName,
			Ply:           ply,
			Tag:           tag,
			Text:          text,
			SuggestedLine: suggestedLine,
			Arrows:        arrows,
			Highlights:    highlights,
			CreatedAt:     now.UTC().Format(time.RFC3339),
		}
		rs.comments = append(rs.comments, entry)
		rs.updatedAt = now
		rs.notifyCoachLocked(sess)
		return map[string]any{
			"message":  fmt.Sprintf("Posted comment on ply %d.", ply),
			"revision": rs.revision,
			"comment":  entry,
		}, nil
	})
}

func (s *Server) waitForPlayer(ctx context.Context, sess *session, args map[string]any) (any, error) {
	if sess.reviewID == "" {
		return nil, errTool("you have not joined a review yet: call join_review with the player's review_token")
	}
	since := int64(intArg(args, "since_revision", int(sess.lastReviewRevision), 0, 1<<30))
	timeout := s.options.MoveWait
	if value, ok := args["timeout_seconds"].(float64); ok {
		timeout = min(timeout, max(0, time.Duration(value*float64(time.Second))))
	}
	view, ok, err := s.reviews.waitForChange(ctx, sess.reviewID, since, timeout)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, errTool("the review session has expired or was closed by the player")
	}
	sess.lastReviewRevision = view.Revision
	return map[string]any{
		"message":   fmt.Sprintf("Session status=%s revision=%d playerPly=%d.", view.Status, view.Revision, view.PlayerPly),
		"status":    view.Status,
		"revision":  view.Revision,
		"changed":   view.Revision > since,
		"focusPly":  view.FocusPly,
		"focusBy":   view.FocusBy,
		"playerPly": view.PlayerPly,
		"coachPly":  view.CoachPly,
		"comments":  view.Comments,
	}, nil
}

func (s *Server) endReview(_ context.Context, sess *session, args map[string]any) (any, error) {
	if sess.reviewID == "" {
		return nil, errTool("you have not joined a review yet: call join_review with the player's review_token")
	}
	summary := agentname.Clip(strings.TrimSpace(stringArg(args["summary"])), 1500)
	var takeaways []string
	if rawList, ok := args["takeaways"].([]any); ok {
		for _, item := range rawList {
			if len(takeaways) >= 6 {
				break
			}
			line := agentname.Clip(strings.TrimSpace(fmt.Sprint(item)), 240)
			if line != "" {
				takeaways = append(takeaways, line)
			}
		}
	}
	return s.reviews.withCoach(sess.reviewID, func(rs *reviewSession, now time.Time) (any, error) {
		rs.status = "ended"
		if summary != "" {
			rs.summary = summary
		}
		if len(takeaways) > 0 {
			rs.takeaways = takeaways
		}
		rs.updatedAt = now
		rs.notifyCoachLocked(sess)
		return map[string]any{
			"message":   "Review session wrapped up with summary and takeaways.",
			"revision":  rs.revision,
			"summary":   rs.summary,
			"takeaways": rs.takeaways,
		}, nil
	})
}

func stringArg(value any) string {
	if s, ok := value.(string); ok {
		return s
	}
	return ""
}
