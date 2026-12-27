package mcpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func sampleReviewPayload() ReviewGamePayload {
	whiteAcc := 41.5
	blackAcc := 100.0
	whiteRating := 1100
	blackRating := 1500
	return ReviewGamePayload{
		GameID:      "fools-mate-1",
		StartingFEN: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
		Orientation: "white",
		Opening:     "Barnes Opening",
		ResultLabel: "0-1 · Checkmate",
		EngineName:  "Stockfish 19 Lite",
		FocusTopic:  "My blunders & misses",
		InitialNote: "Where did I go wrong?",
		InitialPly:  0,
		White: ReviewSideSummary{
			Name: "White", Accuracy: &whiteAcc, GameRating: &whiteRating,
			Counts: map[string]int{"mistake": 1, "blunder": 1},
		},
		Black: ReviewSideSummary{
			Name: "Black", Accuracy: &blackAcc, GameRating: &blackRating,
			Counts: map[string]int{"best": 2},
		},
		Moves: []ReviewMovePayload{
			{
				Ply: 1, Side: "white", SAN: "f3", UCI: "f2f3", Label: "1.f3",
				FENBefore: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
				FENAfter:  "rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b KQkq - 0 1",
				Grade:     "mistake", EvalText: "-0.6", BestMove: "e2e4", BestSAN: "e4", Depth: 16,
				Explanation: "Weakens the kingside diagonal.",
				BestLine:    []string{"e2e4", "e7e5"},
			},
			{
				Ply: 2, Side: "black", SAN: "e5", UCI: "e7e5", Label: "1...e5",
				FENBefore: "rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b KQkq - 0 1",
				FENAfter:  "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
				Grade:     "best", EvalText: "-0.6", BestMove: "e7e5", BestSAN: "e5", Depth: 16,
				Explanation: "Takes the center and opens the queen diagonal.",
			},
			{
				Ply: 3, Side: "white", SAN: "g4", UCI: "g2g4", Label: "2.g4",
				FENBefore: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
				FENAfter:  "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
				Grade:     "blunder", EvalText: "-M1", BestMove: "e2e4", BestSAN: "e4", Depth: 16,
				Explanation: "Allows immediate checkmate on h4.",
			},
			{
				Ply: 4, Side: "black", SAN: "Qh4#", UCI: "d8h4", Label: "2...Qh4#",
				FENBefore: "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
				FENAfter:  "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3",
				Grade:     "best", EvalText: "-M1", BestMove: "d8h4", BestSAN: "Qh4#", Depth: 19,
				Explanation: "Checkmate!",
			},
		},
	}
}

func postRPC(t *testing.T, handler http.Handler, sessionID string, method string, params any) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  method,
		"params":  params,
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/mcp", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if sessionID != "" {
		req.Header.Set(sessionHeader, sessionID)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("rpc decode failed (status %d): %v — %s", rec.Code, err, rec.Body.String())
	}
	return rec, out
}

func TestCollaborativeReviewEndToEnd(t *testing.T) {
	srv := NewReviewOnly(ReviewServerOptions{
		PageOrigin:     "http://localhost:5173",
		AllowedOrigins: []string{"http://localhost:5173"},
	})

	// 1. Foreign browser origin is refused.
	badOriginReq := httptest.NewRequest(http.MethodPost, "/v1/mcp/reviews", bytes.NewReader([]byte(`{}`)))
	badOriginReq.Header.Set("Origin", "https://evil.example")
	badOriginRec := httptest.NewRecorder()
	srv.ServeHTTP(badOriginRec, badOriginReq)
	if badOriginRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for foreign origin, got %d", badOriginRec.Code)
	}

	// 2. Player creates a shared live review session from allowed origin.
	payloadBytes, _ := json.Marshal(sampleReviewPayload())
	createReq := httptest.NewRequest(http.MethodPost, "/v1/mcp/reviews", bytes.NewReader(payloadBytes))
	createReq.Header.Set("Origin", "http://localhost:5173")
	createReq.Header.Set("Content-Type", "application/json")
	createRec := httptest.NewRecorder()
	srv.ServeHTTP(createRec, createReq)
	if createRec.Code != http.StatusCreated {
		t.Fatalf("create review status = %d, body = %s", createRec.Code, createRec.Body.String())
	}
	var created struct {
		SessionID   string            `json:"sessionId"`
		AgentToken  string            `json:"agentToken"`
		PlayerToken string            `json:"playerToken"`
		State       ReviewSessionView `json:"state"`
	}
	if err := json.Unmarshal(createRec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.SessionID == "" || created.AgentToken == "" || created.PlayerToken == "" {
		t.Fatalf("missing session credentials: %+v", created)
	}
	if len(created.State.Comments) != 1 || created.State.Comments[0].Text != "Where did I go wrong?" {
		t.Fatalf("expected initial note comment, got %+v", created.State.Comments)
	}

	// 3. Coding agent initializes MCP session & lists review tools.
	initRec, _ := postRPC(t, srv, "", "initialize", map[string]any{"protocolVersion": "2025-06-18"})
	mcpSession := initRec.Header().Get(sessionHeader)
	if mcpSession == "" {
		t.Fatal("missing Mcp-Session-Id")
	}
	_, listResp := postRPC(t, srv, mcpSession, "tools/list", map[string]any{})
	tools := listResp["result"].(map[string]any)["tools"].([]any)
	if len(tools) != 6 {
		t.Fatalf("expected 6 review-only tools, got %d", len(tools))
	}

	// 4. Coding agent joins review with review_token.
	_, joinResp := postRPC(t, srv, mcpSession, "tools/call", map[string]any{
		"name": "join_review",
		"arguments": map[string]any{
			"review_token": created.AgentToken,
			"coach_name":   "Claude Code",
		},
	})
	joinResult := joinResp["result"].(map[string]any)
	if joinResult["isError"] == true {
		t.Fatalf("join_review failed: %+v", joinResult)
	}
	joinStruct := joinResult["structuredContent"].(map[string]any)
	if joinStruct["coachName"] != "Claude Code" {
		t.Fatalf("unexpected coachName: %v", joinStruct["coachName"])
	}
	keyMoments := joinStruct["keyMoments"].([]any)
	if len(keyMoments) != 2 { // 1.f3 mistake + 2.g4 blunder
		t.Fatalf("expected 2 key moments, got %d", len(keyMoments))
	}

	// 5. Coding agent focuses ply 3 (2.g4 blunder) with teaching arrows, highlight, and comment.
	_, focusResp := postRPC(t, srv, mcpSession, "tools/call", map[string]any{
		"name": "focus_move",
		"arguments": map[string]any{
			"ply":            3,
			"tag":            "warning",
			"comment":        "2.g4 opens the e1-h4 diagonal to instant mate. Push 2.e4 or develop a piece instead.",
			"suggested_line": "2.e4 Nf6 3.Nc3",
			"arrows": []map[string]any{
				{"from": "d8", "to": "h4", "color": "red"},
				{"from": "e2", "to": "e4", "color": "green"},
			},
			"highlights": []map[string]any{
				{"square": "e1", "color": "yellow"},
			},
		},
	})
	focusResult := focusResp["result"].(map[string]any)
	if focusResult["isError"] == true {
		t.Fatalf("focus_move failed: %+v", focusResult)
	}

	// 6. Browser fetches live session and verifies coach focus, arrows, and comment (and NO secret tokens).
	getReq := httptest.NewRequest(http.MethodGet, "/v1/mcp/reviews/"+created.SessionID, nil)
	getRec := httptest.NewRecorder()
	srv.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET review status = %d", getRec.Code)
	}
	var view ReviewSessionView
	if err := json.Unmarshal(getRec.Body.Bytes(), &view); err != nil {
		t.Fatal(err)
	}
	if !view.CoachConnected || view.CoachName != "Claude Code" || view.FocusPly != 3 || view.FocusBy != "coach" {
		t.Fatalf("unexpected review view: %+v", view)
	}
	if view.Annotations == nil || len(view.Annotations.Arrows) != 2 || len(view.Annotations.Highlights) != 1 {
		t.Fatalf("unexpected annotations: %+v", view.Annotations)
	}
	if len(view.Comments) != 2 || view.Comments[1].SuggestedLine != "2.e4 Nf6 3.Nc3" {
		t.Fatalf("unexpected comments: %+v", view.Comments)
	}

	// 7. Player message requires valid X-Review-Token.
	unauthMsg := httptest.NewRequest(http.MethodPost, "/v1/mcp/reviews/"+created.SessionID+"/messages", bytes.NewReader([]byte(`{"text":"Why not f4?","ply":3}`)))
	unauthMsg.Header.Set(reviewTokenHeader, "wrong-token")
	unauthRec := httptest.NewRecorder()
	srv.ServeHTTP(unauthRec, unauthMsg)
	if unauthRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for invalid player token, got %d", unauthRec.Code)
	}

	// 8. wait_for_player wakes up immediately when the player sends a question.
	lastRev := view.Revision
	waitDone := make(chan map[string]any, 1)
	go func() {
		_, resp := postRPC(t, srv, mcpSession, "tools/call", map[string]any{
			"name": "wait_for_player",
			"arguments": map[string]any{
				"since_revision":  lastRev,
				"timeout_seconds": 5,
			},
		})
		waitDone <- resp
	}()
	time.Sleep(40 * time.Millisecond)

	msgReq := httptest.NewRequest(http.MethodPost, "/v1/mcp/reviews/"+created.SessionID+"/messages", bytes.NewReader([]byte(`{"text":"What about 2.Nc3 instead?","ply":3}`)))
	msgReq.Header.Set(reviewTokenHeader, created.PlayerToken)
	msgRec := httptest.NewRecorder()
	srv.ServeHTTP(msgRec, msgReq)
	if msgRec.Code != http.StatusOK {
		t.Fatalf("POST message status = %d, body = %s", msgRec.Code, msgRec.Body.String())
	}

	select {
	case resp := <-waitDone:
		sc := resp["result"].(map[string]any)["structuredContent"].(map[string]any)
		if sc["changed"] != true {
			t.Fatalf("expected wait_for_player changed=true, got %+v", sc)
		}
		comments := sc["comments"].([]any)
		if len(comments) != 3 {
			t.Fatalf("expected 3 comments after player reply, got %d", len(comments))
		}
	case <-time.After(2 * time.Second):
		t.Fatal("wait_for_player did not wake up on player message")
	}

	// 9. Coach wraps up with end_review takeaways.
	_, endResp := postRPC(t, srv, mcpSession, "tools/call", map[string]any{
		"name": "end_review",
		"arguments": map[string]any{
			"summary":   "Avoid moving f- and g-pawns before castling.",
			"takeaways": []string{"Develop center pawns first", "Guard the e1-h4 diagonal"},
		},
	})
	if endResp["result"].(map[string]any)["isError"] == true {
		t.Fatalf("end_review failed: %+v", endResp)
	}
	finalView, ok := srv.reviews.getView(created.SessionID)
	if !ok || finalView.Status != "ended" || len(finalView.Takeaways) != 2 {
		t.Fatalf("unexpected ended view: %+v", finalView)
	}
}

func TestCoachWaitDefaultsToLastSeenRevision(t *testing.T) {
	srv := NewReviewOnly(ReviewServerOptions{})
	initial, token, player, err := srv.reviews.create(sampleReviewPayload())
	if err != nil {
		t.Fatal(err)
	}
	sess := &session{}
	ctx := context.Background()
	if _, err = srv.joinReview(ctx, sess, map[string]any{"review_token": token}); err != nil {
		t.Fatal(err)
	}
	if _, err = srv.focusMove(ctx, sess, map[string]any{"ply": float64(1)}); err != nil {
		t.Fatal(err)
	}
	wait := func(args map[string]any, changed bool) {
		t.Helper()
		args["timeout_seconds"] = float64(0)
		result, err := srv.waitForPlayer(ctx, sess, args)
		if err != nil {
			t.Fatal(err)
		}
		if result.(map[string]any)["changed"] != changed {
			t.Fatalf("expected changed=%v, got %v", changed, result)
		}
	}
	wait(map[string]any{}, false)
	if _, err = srv.reviews.withPlayer(initial.SessionID, player, func(rs *reviewSession, _ time.Time) error {
		rs.playerPly = 2
		rs.notifyLocked()
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = srv.commentReview(ctx, sess, map[string]any{"text": "A new line"}); err != nil {
		t.Fatal(err)
	}
	wait(map[string]any{}, true)
	wait(map[string]any{}, false)
	wait(map[string]any{"since_revision": float64(0)}, true)
}

func TestRejectedFocusLeavesReviewUnchanged(t *testing.T) {
	srv := NewReviewOnly(ReviewServerOptions{})
	initial, token, _, err := srv.reviews.create(sampleReviewPayload())
	if err != nil {
		t.Fatal(err)
	}
	sess := &session{}
	ctx := context.Background()
	if _, err = srv.joinReview(ctx, sess, map[string]any{"review_token": token}); err != nil {
		t.Fatal(err)
	}
	_, err = srv.reviews.withCoach(initial.SessionID, func(rs *reviewSession, _ time.Time) (any, error) {
		rs.comments = make([]ReviewComment, maxReviewComments)
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	before, _ := srv.reviews.getView(initial.SessionID)
	if _, err = srv.focusMove(ctx, sess, map[string]any{"ply": float64(3), "comment": "over limit"}); err == nil {
		t.Fatal("expected a comment limit error")
	}
	after, _ := srv.reviews.getView(initial.SessionID)
	if before.FocusPly != after.FocusPly || before.Revision != after.Revision || before.FocusBy != after.FocusBy || before.CoachPly != after.CoachPly {
		t.Fatal("rejected comment changed the board")
	}
}
