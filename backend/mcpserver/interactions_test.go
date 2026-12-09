package mcpserver

import (
	"strings"
	"testing"
	"time"
)

func TestSpectatorStoreHeartbeatExpires(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	store := newSpectatorStore(func() time.Time { return now })
	if got := store.heartbeat("m1", "viewer-aaaa"); got != 1 {
		t.Fatalf("viewers = %d, want 1", got)
	}
	if got := store.heartbeat("m1", "viewer-bbbb"); got != 2 {
		t.Fatalf("viewers = %d, want 2", got)
	}
	if got := store.heartbeat("m1", "bad"); got != 0 {
		t.Fatalf("malformed viewer counted: %d", got)
	}
	now = now.Add(spectatorViewerTTL)
	if viewers, _ := store.view("m1"); viewers != 0 {
		t.Fatalf("viewers after TTL = %d, want 0", viewers)
	}
	if len(store.matches) != 0 {
		t.Fatal("empty match state was retained")
	}
}

func TestSpectatorStorePostValidatesAndBounds(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	store := newSpectatorStore(func() time.Time { return now })
	if _, err := store.post("m1", "viewer-aaaa", "reaction", "", "", "💩"); err == nil {
		t.Fatal("unsupported reaction accepted")
	}
	if _, err := store.post("m1", "viewer-aaaa", "message", "x", "  \n ", ""); err == nil {
		t.Fatal("blank message accepted")
	}
	if _, err := store.post("m1", "short", "message", "x", "hi", ""); err == nil {
		t.Fatal("invalid viewer accepted")
	}
	event, err := store.post("m1", "viewer-aaaa", "message", "  ", "hi\x00there "+strings.Repeat("a", 400), "")
	if err != nil {
		t.Fatal(err)
	}
	if event.Name != "Viewer" || strings.ContainsRune(event.Text, 0) || len([]rune(event.Text)) != maxSpectatorMessageRunes {
		t.Fatalf("unexpected event %+v", event)
	}
	for i := 0; i < maxSpectatorEvents+5; i++ {
		if _, err := store.post("m1", "viewer-aaaa", "reaction", "n", "", "🔥"); err != nil {
			t.Fatal(err)
		}
	}
	viewers, events := store.view("m1")
	if viewers != 1 || len(events) != maxSpectatorEvents {
		t.Fatalf("viewers=%d events=%d", viewers, len(events))
	}
	if events[0].ID == events[1].ID {
		t.Fatal("event IDs repeat")
	}
}
