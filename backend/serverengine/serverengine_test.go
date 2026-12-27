package serverengine

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/Kamkmgamer/kamkmchess/backend/online"
	"github.com/Kamkmgamer/kamkmchess/backend/onlineauth"
)

func TestEngineSeatStrengthRoundTrip(t *testing.T) {
	for _, test := range []struct{ input, want int }{{0, 0}, {1, 800}, {1700, 1700}, {4000, 3190}} {
		id, err := ParticipantIDWithElo(750*time.Millisecond, test.input)
		if err != nil {
			t.Fatal(err)
		}
		if think, ok := ThinkOf(id); !ok || think != 750*time.Millisecond {
			t.Fatalf("invalid think time for %q: %v", id, think)
		}
		if got := EloOf(id); got != test.want {
			t.Errorf("EloOf(%q) = %d, want %d", id, got, test.want)
		}
	}
}

type fakeMatches struct {
	match       online.Match
	executed    []online.Command
	validateErr error
	validated   []online.CreateMatchSetup
	created     []online.CreateMatchSetup
}

func (f *fakeMatches) ValidateSetup(_ context.Context, setup online.CreateMatchSetup) error {
	f.validated = append(f.validated, setup)
	return f.validateErr
}

func (f *fakeMatches) GetMatch(context.Context, string) (online.Match, error) { return f.match, nil }

func (f *fakeMatches) AcquireRunnerLease(context.Context, online.ParticipantRef, online.RunnerLeaseRequest) (online.RunnerLease, error) {
	return online.RunnerLease{LeaseID: "lease-0001"}, nil
}

func (f *fakeMatches) Execute(_ context.Context, _ online.ParticipantRef, cmd online.Command) (online.CommandResult, error) {
	f.executed = append(f.executed, cmd)
	return online.CommandResult{}, nil
}

func (f *fakeMatches) CreateAllocatedMatch(_ context.Context, _ online.ParticipantRef, setup online.CreateMatchSetup, _ string) (online.CommandResult, error) {
	f.created = append(f.created, setup)
	return online.CommandResult{Receipt: online.Receipt{MatchID: f.match.MatchID}}, nil
}

type fakeCredentials struct{ now time.Time }

func (f fakeCredentials) IssueEngineSeatCredential(_ context.Context, r onlineauth.EngineSeatRequest) (onlineauth.EngineSeatCredentialOutcome, error) {
	return onlineauth.EngineSeatCredentialOutcome{Issued: true, Credential: onlineauth.IssuedSeatCredential{
		CredentialID: "cred", GuestID: r.GuestID, MatchID: r.MatchID, Seat: r.Seat, Origin: r.Origin, ExpiresAt: f.now.Add(time.Hour),
	}}, nil
}

type fakeMover struct{ calls int }

func (f *fakeMover) BestMove(context.Context, string, time.Duration) (string, error) {
	f.calls++
	return "e2e4", nil
}

// An engine-white invitation nobody joined is left alone while it is fresh
// and cancelled by the engine seat once it is stale.
func TestPlayCancelsAStaleUnjoinedInvitation(t *testing.T) {
	created := time.Date(2026, 11, 24, 9, 0, 0, 0, time.UTC)
	owner := ParticipantPrefix + "1000:abcd"
	matches := &fakeMatches{match: online.Match{
		MatchID: "match-0001", Status: online.MatchActive, Version: 3, ControlEpoch: 1,
		PositionFEN: StandardStartingPosition, UpdatedAt: created,
		Seats: []online.MatchSeat{{Seat: online.SeatWhite, Participant: online.ParticipantRef{Kind: online.ParticipantGuest, ID: owner}, Control: online.SeatControl{Kind: online.ControlEngine}}},
	}}
	now := created.Add(30 * time.Minute)
	mover := &fakeMover{}
	s, err := New(Options{Matches: matches, Credentials: fakeCredentials{now: now}, Mover: mover, ActiveSeats: func(context.Context, int) ([]SeatRef, error) { return nil, nil }, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	s.SetReadiness(func(online.Match) bool { return false })
	ref := SeatRef{MatchID: "match-0001", Seat: online.SeatWhite, OwnerID: owner}

	if err = s.Play(context.Background(), ref); err != nil {
		t.Fatal(err)
	}
	if len(matches.executed) != 0 || mover.calls != 0 {
		t.Fatalf("a fresh invitation was touched: %+v", matches.executed)
	}

	now = created.Add(DefaultUnjoinedTimeout)
	if err = s.Play(context.Background(), ref); err != nil {
		t.Fatal(err)
	}
	if len(matches.executed) != 1 || matches.executed[0].Action.Kind != online.ActionCancel || mover.calls != 0 {
		t.Fatalf("the stale invitation was not cancelled: %+v", matches.executed)
	}
	if err = matches.executed[0].Validate(); err != nil {
		t.Fatalf("the cancel command is invalid: %v", err)
	}
}

// A started game is never cancelled, however long the gate stays closed.
func TestPlayNeverCancelsAStartedGame(t *testing.T) {
	created := time.Date(2026, 11, 24, 9, 0, 0, 0, time.UTC)
	owner := ParticipantPrefix + "1000:abcd"
	matches := &fakeMatches{match: online.Match{
		MatchID: "match-0002", Status: online.MatchActive, Version: 3, ControlEpoch: 1,
		PositionFEN: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", UpdatedAt: created,
		Moves: []online.Move{{Seat: online.SeatWhite}},
		Seats: []online.MatchSeat{{Seat: online.SeatBlack, Participant: online.ParticipantRef{Kind: online.ParticipantGuest, ID: owner}, Control: online.SeatControl{Kind: online.ControlEngine}}},
	}}
	now := created.Add(2 * DefaultUnjoinedTimeout)
	s, _ := New(Options{Matches: matches, Credentials: fakeCredentials{now: now}, Mover: &fakeMover{}, ActiveSeats: func(context.Context, int) ([]SeatRef, error) { return nil, nil }, Now: func() time.Time { return now }})
	s.SetReadiness(func(online.Match) bool { return false })
	if err := s.Play(context.Background(), SeatRef{MatchID: "match-0002", Seat: online.SeatBlack, OwnerID: owner}); err != nil {
		t.Fatal(err)
	}
	if len(matches.executed) != 0 {
		t.Fatalf("a started game was cancelled: %+v", matches.executed)
	}
}

func createFixture(t *testing.T, matches *fakeMatches) *Service {
	t.Helper()
	now := time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)
	s, err := New(Options{Matches: matches, Credentials: fakeCredentials{now: now}, Mover: &fakeMover{}, ActiveSeats: func(context.Context, int) ([]SeatRef, error) { return nil, nil }, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func createRequest(fen string, imported *online.MatchImport) MatchRequest {
	label := "Agent"
	return MatchRequest{
		Actor:       online.ParticipantRef{Kind: online.ParticipantGuest, ID: "mcp-agent:a"},
		Opponent:    online.CreateSeat{Participant: online.ParticipantRef{Kind: online.ParticipantGuest, ID: "mcp-agent:a"}, PublicLabel: "Agent", Control: online.SeatControl{Kind: online.ControlAgent, ModelLabel: &label}},
		EngineSeat:  online.SeatBlack,
		TimeControl: online.TimeControl{StartingTimeMs: 60_000},
		Think:       time.Second,
		StartingFEN: fen,
		Import:      imported,
		OperationID: "mcp-operation-0001",
	}
}

// The imported opening travels with the setup, and the rules process checks
// the starting position before the match is created.
func TestCreateMatchValidatesAndStoresTheImportedOpening(t *testing.T) {
	matches := &fakeMatches{match: online.Match{MatchID: "match-0003"}}
	imported := &online.MatchImport{SourceFEN: StandardStartingPosition, MovesSAN: []string{"e4", "e5"}}
	afterE4E5 := "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2"
	if _, err := createFixture(t, matches).CreateMatch(context.Background(), createRequest(afterE4E5, imported)); err != nil {
		t.Fatal(err)
	}
	if len(matches.validated) != 1 || matches.validated[0].StartingFEN != afterE4E5 {
		t.Fatalf("the setup was not validated: %+v", matches.validated)
	}
	if len(matches.created) != 1 || matches.created[0].Import != imported || matches.created[0].StartingFEN != afterE4E5 {
		t.Fatalf("the imported opening was not passed to the writer: %+v", matches.created)
	}
}

// A position the rules process refuses, such as a checkmate, never becomes a
// match.
func TestCreateMatchRefusesAFinishedStartingPosition(t *testing.T) {
	matches := &fakeMatches{match: online.Match{MatchID: "match-0004"}, validateErr: fmt.Errorf("%w: %w", online.ErrInvalidContract, online.ErrActionNotAllowed)}
	foolsMate := "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"
	_, err := createFixture(t, matches).CreateMatch(context.Background(), createRequest(foolsMate, nil))
	if !errors.Is(err, online.ErrActionNotAllowed) {
		t.Fatalf("err = %v, want the finished position refusal", err)
	}
	if len(matches.created) != 0 {
		t.Fatalf("a finished position created a match: %+v", matches.created)
	}
}
