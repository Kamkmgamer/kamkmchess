package mcpserver

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Kamkmgamer/kamkmchess/backend/agentname"
	"github.com/Kamkmgamer/kamkmchess/backend/ratelimit"
)

const reviewTokenHeader = "X-Review-Token"

func (s *Server) serveReviewHTTP(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/v1/mcp/reviews")
	path = strings.TrimPrefix(path, "/")
	if path == "" {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST, OPTIONS")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		s.handleCreateReview(w, r)
		return
	}

	parts := strings.Split(path, "/")
	sessionID := parts[0]
	action := ""
	if len(parts) == 2 {
		action = parts[1]
	} else if len(parts) > 2 {
		http.NotFound(w, r)
		return
	}

	switch {
	case action == "" && r.Method == http.MethodGet:
		s.handleGetReview(w, r, sessionID)
	case action == "" && r.Method == http.MethodDelete:
		s.handleDeleteReview(w, r, sessionID)
	case action == "messages" && r.Method == http.MethodPost:
		s.handlePlayerMessage(w, r, sessionID)
	case action == "focus" && r.Method == http.MethodPost:
		s.handlePlayerFocus(w, r, sessionID)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *Server) handleCreateReview(w http.ResponseWriter, r *http.Request) {
	address := ratelimit.ClientAddress(r, s.options.TrustProxy)
	if !s.reviewCreates.Allow(address) {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": "too many review sessions created this hour; try again later"})
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxReviewBody+1))
	if err != nil || len(raw) > maxReviewBody {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "review payload is too large"})
		return
	}
	var payload ReviewGamePayload
	if err = json.Unmarshal(raw, &payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid review payload JSON"})
		return
	}
	view, agentToken, playerToken, err := s.reviews.create(payload)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, errTooManyReviews) {
			status = http.StatusServiceUnavailable
		}
		writeJSON(w, status, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"sessionId":   view.SessionID,
		"agentToken":  agentToken,
		"playerToken": playerToken,
		"state":       view,
	})
}

func (s *Server) handleGetReview(w http.ResponseWriter, r *http.Request, sessionID string) {
	since := int64(0)
	if raw := r.URL.Query().Get("since"); raw != "" {
		if parsed, err := strconv.ParseInt(raw, 10, 64); err == nil && parsed > 0 {
			since = parsed
		}
	}
	wait := time.Duration(0)
	if raw := r.URL.Query().Get("wait"); raw != "" {
		if parsed, err := strconv.ParseFloat(raw, 64); err == nil && parsed > 0 {
			wait = min(15*time.Second, time.Duration(parsed*float64(time.Second)))
		}
	}
	var (
		view ReviewSessionView
		ok   bool
		err  error
	)
	if wait > 0 && since > 0 {
		view, ok, err = s.reviews.waitForChange(r.Context(), sessionID, since, wait)
		if err != nil {
			return
		}
	} else {
		view, ok = s.reviews.getView(sessionID)
	}
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "review session not found"})
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handlePlayerMessage(w http.ResponseWriter, r *http.Request, sessionID string) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBody+1))
	if err != nil || len(raw) > maxBody {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "message is too large"})
		return
	}
	var body struct {
		Text string `json:"text"`
		Ply  *int   `json:"ply"`
	}
	if err = json.Unmarshal(raw, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid message JSON"})
		return
	}
	text := agentname.Clip(strings.TrimSpace(body.Text), 1500)
	if text == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "message text is required"})
		return
	}
	view, err := s.reviews.withPlayer(sessionID, r.Header.Get(reviewTokenHeader), func(rs *reviewSession, now time.Time) error {
		if rs.status == "ended" {
			return errors.New("this review session has already ended")
		}
		if len(rs.comments) >= maxReviewComments {
			return errors.New("comment limit reached for this review session")
		}
		ply := rs.playerPly
		if body.Ply != nil {
			ply = min(len(rs.game.Moves), max(0, *body.Ply))
			rs.playerPly = ply
		}
		msgID, _ := randomSecret(8)
		rs.comments = append(rs.comments, ReviewComment{
			ID:         msgID,
			Author:     "player",
			AuthorName: "You",
			Ply:        ply,
			Tag:        "question",
			Text:       text,
			CreatedAt:  now.UTC().Format(time.RFC3339),
		})
		rs.notifyLocked()
		return nil
	})
	if err != nil {
		writeReviewError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handlePlayerFocus(w http.ResponseWriter, r *http.Request, sessionID string) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBody+1))
	if err != nil || len(raw) > maxBody {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "request too large"})
		return
	}
	var body struct {
		Ply int `json:"ply"`
	}
	if err = json.Unmarshal(raw, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid focus JSON"})
		return
	}
	view, err := s.reviews.withPlayer(sessionID, r.Header.Get(reviewTokenHeader), func(rs *reviewSession, _ time.Time) error {
		if rs.status == "ended" {
			return errors.New("this review session has already ended")
		}
		ply := min(len(rs.game.Moves), max(0, body.Ply))
		if rs.playerPly == ply && rs.focusPly == ply && rs.focusBy == "player" {
			return nil
		}
		rs.playerPly = ply
		rs.focusPly = ply
		rs.focusBy = "player"
		rs.notifyLocked()
		return nil
	})
	if err != nil {
		writeReviewError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleDeleteReview(w http.ResponseWriter, r *http.Request, sessionID string) {
	if err := s.reviews.deleteByPlayer(sessionID, r.Header.Get(reviewTokenHeader)); err != nil {
		writeReviewError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func writeReviewError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errReviewNotFound):
		writeJSON(w, http.StatusNotFound, map[string]any{"error": err.Error()})
	case errors.Is(err, errReviewForbidden):
		writeJSON(w, http.StatusForbidden, map[string]any{"error": err.Error()})
	default:
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
	}
}
