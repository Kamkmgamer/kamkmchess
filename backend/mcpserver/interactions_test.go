package mcpserver

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestSpectatorStoreHeartbeatExpires(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	store := newSpectatorStore(func() time.Time { return now })
	if got := store.heartbeat("m1", "viewer-aaaa", "203.0.113.1"); got != 1 {
		t.Fatalf("viewers = %d, want 1", got)
	}
	if got := store.heartbeat("m1", "viewer-bbbb", "203.0.113.2"); got != 2 {
		t.Fatalf("viewers = %d, want 2", got)
	}
	if got := store.heartbeat("m1", "bad", "203.0.113.3"); got != 0 {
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
	if _, err := store.post("m1", "viewer-aaaa", "203.0.113.1", "reaction", "", "", "💩"); err == nil {
		t.Fatal("unsupported reaction accepted")
	}
	if _, err := store.post("m1", "viewer-aaaa", "203.0.113.1", "message", "x", "  \n ", ""); err == nil {
		t.Fatal("blank message accepted")
	}
	if _, err := store.post("m1", "short", "203.0.113.1", "message", "x", "hi", ""); err == nil {
		t.Fatal("invalid viewer accepted")
	}
	event, err := store.post("m1", "viewer-aaaa", "203.0.113.1", "message", "  ", "hi\x00there "+strings.Repeat("a", 400), "")
	if err != nil {
		t.Fatal(err)
	}
	if event.Name != "Viewer" || strings.ContainsRune(event.Text, 0) || len([]rune(event.Text)) != maxSpectatorMessageRunes {
		t.Fatalf("unexpected event %+v", event)
	}
	for i := 0; i < maxSpectatorEvents+5; i++ {
		if _, err := store.post("m1", "viewer-aaaa", "203.0.113.1", "reaction", "n", "", "🔥"); err != nil {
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

// A game's chat is released after its idle retention even when nobody opens
// that game again: any later use of the store sweeps it.
func TestSpectatorStoreSweepsUnvisitedGames(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	store := newSpectatorStore(func() time.Time { return now })
	if _, err := store.post("quiet", "viewer-aaaa", "203.0.113.1", "message", "Sam", "gg", ""); err != nil {
		t.Fatal(err)
	}
	now = now.Add(spectatorIdleRetention - time.Second)
	store.heartbeat("busy", "viewer-bbbb", "203.0.113.2")
	if store.matches["quiet"] == nil {
		t.Fatal("chat dropped before its idle retention")
	}
	now = now.Add(spectatorSweepInterval)
	store.heartbeat("busy", "viewer-bbbb", "203.0.113.2")
	if store.matches["quiet"] != nil {
		t.Fatal("idle chat of an unvisited game was retained")
	}
	if store.matches["busy"] == nil {
		t.Fatal("watched game was swept")
	}
}

func TestSpectatorStoreBoundsGames(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	store := newSpectatorStore(func() time.Time { return now })
	for i := 0; i < maxSpectatorMatches; i++ {
		if _, err := store.post(fmt.Sprintf("m%d", i), "viewer-aaaa", "203.0.113.1", "reaction", "n", "", "🔥"); err != nil {
			t.Fatal(err)
		}
		now = now.Add(time.Millisecond)
	}
	if _, err := store.post("newest", "viewer-aaaa", "203.0.113.1", "reaction", "n", "", "🔥"); err != nil {
		t.Fatal(err)
	}
	if len(store.matches) != maxSpectatorMatches {
		t.Fatalf("games = %d, want %d", len(store.matches), maxSpectatorMatches)
	}
	if store.matches["m0"] != nil || store.matches["newest"] == nil {
		t.Fatal("the game touched longest ago was not the one evicted")
	}
}

func TestSpectatorStoreLimitsViewersPerAddress(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	store := newSpectatorStore(func() time.Time { return now })
	var got int
	for i := 0; i < maxViewersPerAddress+20; i++ {
		got = store.heartbeat("m1", fmt.Sprintf("viewer-%04d", i), "203.0.113.1")
	}
	if got != maxViewersPerAddress {
		t.Fatalf("viewers from one address = %d, want %d", got, maxViewersPerAddress)
	}
	if got = store.heartbeat("m1", "viewer-0000", "203.0.113.1"); got != maxViewersPerAddress {
		t.Fatalf("known viewer refresh changed the count to %d", got)
	}
	if got = store.heartbeat("m1", "viewer-other", "198.51.100.7"); got != maxViewersPerAddress+1 {
		t.Fatalf("another address was not counted: %d", got)
	}
	// Once the earlier tabs stop polling, the address has room again.
	now = now.Add(spectatorViewerTTL)
	if got = store.heartbeat("m1", "viewer-fresh", "203.0.113.1"); got != 1 {
		t.Fatalf("viewers after expiry = %d, want 1", got)
	}
}

func TestSpectatorEventIDsCarryTheStoreEpoch(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	before := newSpectatorStore(func() time.Time { return now })
	after := newSpectatorStore(func() time.Time { return now })
	if before.epoch == "" || before.epoch == after.epoch {
		t.Fatalf("epochs %q and %q do not tell restarts apart", before.epoch, after.epoch)
	}
	first, err := before.post("m1", "viewer-aaaa", "203.0.113.1", "message", "Sam", "hi", "")
	if err != nil {
		t.Fatal(err)
	}
	again, err := after.post("m1", "viewer-aaaa", "203.0.113.1", "message", "Sam", "hi", "")
	if err != nil {
		t.Fatal(err)
	}
	if first.ID == again.ID || !strings.HasSuffix(first.ID, "-"+before.epoch+"-1") {
		t.Fatalf("ids %q and %q", first.ID, again.ID)
	}
}
