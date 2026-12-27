package mcpserver

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

type fakeRow struct{ value int }

func (r fakeRow) Scan(dest ...any) error {
	*(dest[0].(*int)) = r.value
	return nil
}

type fakeQuerier struct {
	sql   string
	value int
}

func (q *fakeQuerier) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	q.sql = sql
	return fakeRow{value: q.value}
}

func TestPostgresActiveGamesExcludesStaleUnstartedMatches(t *testing.T) {
	db := &fakeQuerier{value: 3}
	got, err := PostgresActiveGames(db)(context.Background())
	if err != nil || got != 3 {
		t.Fatalf("PostgresActiveGames() = (%d, %v), want (3, nil)", got, err)
	}
	for _, fragment := range []string{"JOIN online_clocks", "white_moved", "black_moved", "active_seat IS NOT NULL", "reply_seat IS NOT NULL", "interval '1 hour'"} {
		if !strings.Contains(db.sql, fragment) {
			t.Fatalf("active-games query missing %q: %s", fragment, db.sql)
		}
	}
}

func TestMoveWaitClampsTheRequestedReplyWait(t *testing.T) {
	const bound = 25 * time.Second
	for name, test := range map[string]struct {
		requested any
		want      time.Duration
	}{
		"absent":   {nil, bound},         // agent runners keep the full wait
		"zero":     {float64(0), 0},      // the human's page reconciles through its own poll
		"over":     {float64(99), bound}, // never longer than the bound
		"negative": {float64(-3), 0},     // a negative wait cannot wait at all
		"partial":  {1.5, 1500 * time.Millisecond},
	} {
		if got := moveWait(test.requested, bound); got != test.want {
			t.Fatalf("moveWait(%s) = %s, want %s", name, got, test.want)
		}
	}
}

func TestToolResultTextCompactsBoardResults(t *testing.T) {
	result := map[string]any{
		"result":  "accepted",
		"message": "Played e2e4.",
		"board": map[string]any{
			"status": "opponent-turn",
			"fen":    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
			"input":  map[string]any{"moves": "e4 e5"},
		},
	}
	wrapper := toolResult(result, nil)
	content := wrapper["content"].([]map[string]any)
	text, ok := content[0]["text"].(string)
	if !ok {
		t.Fatal("tool result text was not a string")
	}
	if strings.Contains(text, "e4 e5") || strings.Contains(text, "current-match-input") {
		t.Fatalf("board history leaked into the text fallback: %s", text)
	}
	if wrapper["structuredContent"] == nil {
		t.Fatal("structured board content was dropped")
	}
}

func TestSessionsExpireAndAreBounded(t *testing.T) {
	now := time.Unix(0, 0)
	store := newSessionStore(1, time.Minute, func() time.Time { return now })
	id, err := store.create()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = store.create(); err == nil {
		t.Fatal("the store grew past its bound")
	}
	if _, ok := store.get(id); !ok {
		t.Fatal("a fresh session was missing")
	}
	now = now.Add(2 * time.Minute)
	if _, ok := store.get(id); ok {
		t.Fatal("an idle session survived")
	}
	if _, err = store.create(); err != nil {
		t.Fatal("an expired session kept its slot")
	}
}
