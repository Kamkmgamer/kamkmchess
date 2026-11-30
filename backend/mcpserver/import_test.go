package mcpserver

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Kamkmgamer/kamkmchess/backend/agentboards"
	"github.com/Kamkmgamer/kamkmchess/backend/online"
	"github.com/Kamkmgamer/kamkmchess/backend/onlineauth"
	"github.com/Kamkmgamer/kamkmchess/backend/serverengine"
)

const (
	importSourceFEN = serverengine.StandardStartingPosition
	// The position after 1. e4 e5, White to move.
	importStartFEN = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2"
)

// importMatches stands in for the online service. A created match is the
// setup it was created from.
type importMatches struct {
	match       online.Match
	validateErr error
	validated   []online.CreateMatchSetup
	created     []online.CreateMatchSetup
}

func (m *importMatches) GetMatch(context.Context, string) (online.Match, error) { return m.match, nil }

func (m *importMatches) AcquireRunnerLease(context.Context, online.ParticipantRef, online.RunnerLeaseRequest) (online.RunnerLease, error) {
	return online.RunnerLease{LeaseID: "lease-import-1"}, nil
}

func (m *importMatches) Execute(context.Context, online.ParticipantRef, online.Command) (online.CommandResult, error) {
	return online.CommandResult{}, nil
}

func (m *importMatches) ValidateSetup(_ context.Context, setup online.CreateMatchSetup) error {
	m.validated = append(m.validated, setup)
	return m.validateErr
}

func (m *importMatches) CreateAllocatedMatch(_ context.Context, _ online.ParticipantRef, setup online.CreateMatchSetup, _ string) (online.CommandResult, error) {
	m.created = append(m.created, setup)
	m.match = matchOf("match-shared-0001", setup.StartingFEN, setup.Import,
		online.MatchSeat{Seat: online.SeatWhite, Participant: setup.Seats.White.Participant, PublicLabel: setup.Seats.White.PublicLabel, Control: setup.Seats.White.Control},
		online.MatchSeat{Seat: online.SeatBlack, Participant: setup.Seats.Black.Participant, PublicLabel: setup.Seats.Black.PublicLabel, Control: setup.Seats.Black.Control})
	return online.CommandResult{Receipt: online.Receipt{MatchID: m.match.MatchID}}, nil
}

func matchOf(id, fen string, imported *online.MatchImport, seats ...online.MatchSeat) online.Match {
	return online.Match{MatchID: id, Variant: "orthodox", StartingFEN: fen, PositionFEN: fen, Status: online.MatchActive, Version: 1, ControlEpoch: 1, Seats: seats, Import: imported}
}

// importEngine stands in for the server engine driver.
type importEngine struct {
	matches  *importMatches
	requests []serverengine.MatchRequest
	err      error
}

func (e *importEngine) CreateMatch(_ context.Context, request serverengine.MatchRequest) (online.Match, error) {
	e.requests = append(e.requests, request)
	if e.err != nil {
		return online.Match{}, e.err
	}
	agentSeat, _ := request.EngineSeat.Other()
	label := serverengine.Label
	e.matches.match = matchOf("match-engine-0001", request.StartingFEN, request.Import,
		online.MatchSeat{Seat: agentSeat, Participant: request.Opponent.Participant, PublicLabel: request.Opponent.PublicLabel, Control: request.Opponent.Control},
		online.MatchSeat{Seat: request.EngineSeat, Participant: online.ParticipantRef{Kind: online.ParticipantGuest, ID: serverengine.ParticipantPrefix + "1000:ab"}, PublicLabel: label, Control: online.SeatControl{Kind: online.ControlEngine, ModelLabel: &label}})
	return e.matches.match, nil
}

type importCredentials struct{}

func (importCredentials) IssueEngineSeatCredential(_ context.Context, r onlineauth.EngineSeatRequest) (onlineauth.EngineSeatCredentialOutcome, error) {
	return onlineauth.EngineSeatCredentialOutcome{Issued: true, Credential: onlineauth.IssuedSeatCredential{
		CredentialID: "cred-" + r.GuestID, GuestID: r.GuestID, MatchID: r.MatchID, Seat: r.Seat, Origin: r.Origin, Secret: "secret-" + r.GuestID, ExpiresAt: time.Now().Add(time.Hour),
	}}, nil
}

type importRecords struct{ games []agentboards.Game }

func (r *importRecords) InviteValid(context.Context, string) (bool, error) { return true, nil }

func (r *importRecords) Record(_ context.Context, game agentboards.Game, _ string) (bool, error) {
	r.games = append(r.games, game)
	return false, nil
}

type importFixture struct {
	server  *Server
	matches *importMatches
	engine  *importEngine
	records *importRecords
}

func newImportFixture(t *testing.T) importFixture {
	t.Helper()
	matches := &importMatches{}
	engine := &importEngine{matches: matches}
	records := &importRecords{}
	server, err := New(Options{Matches: matches, Engine: engine, Credentials: importCredentials{}, Authenticator: fakeAuthenticator{},
		ActiveGames: func(context.Context) (int, error) { return 0, nil }, Records: records, MoveWait: 20 * time.Millisecond, Poll: time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	return importFixture{server: server, matches: matches, engine: engine, records: records}
}

// start calls start_game on a fresh session.
func (f importFixture) start(t *testing.T, args map[string]any) (map[string]any, error) {
	t.Helper()
	id, err := f.server.sessions.create()
	if err != nil {
		t.Fatal(err)
	}
	sess, _ := f.server.sessions.get(id)
	result, err := f.server.call(context.Background(), sess, "198.51.100.7", "start_game", args)
	if err != nil {
		return nil, err
	}
	return result.(map[string]any), nil
}

func importArgs(extra map[string]any) map[string]any {
	args := map[string]any{
		"model_name":      "Claude Opus 5.5",
		"starting_fen":    importStartFEN,
		"imported_prefix": map[string]any{"starting_fen": importSourceFEN, "moves": []any{"e4", "e5"}},
	}
	for key, value := range extra {
		args[key] = value
	}
	return args
}

func TestStartGameSchemaOffersImportedPrefix(t *testing.T) {
	for _, tool := range toolList() {
		if tool["name"] != "start_game" {
			continue
		}
		properties := tool["inputSchema"].(map[string]any)["properties"].(map[string]any)
		prefix, ok := properties["imported_prefix"].(map[string]any)
		if !ok || prefix["type"] != "object" {
			t.Fatalf("imported_prefix missing from the start_game schema: %v", properties["imported_prefix"])
		}
		inner := prefix["properties"].(map[string]any)
		if inner["starting_fen"] == nil || inner["moves"] == nil {
			t.Fatalf("imported_prefix fields missing: %v", inner)
		}
		return
	}
	t.Fatal("start_game is not listed")
}

// Against Stockfish the opening reaches the server engine with the starting
// position, the agent's input carries the whole game, and nothing is ranked.
func TestStartGameStoresTheImportedOpeningAgainstTheEngine(t *testing.T) {
	f := newImportFixture(t)
	board, err := f.start(t, importArgs(nil))
	if err != nil {
		t.Fatal(err)
	}
	if len(f.engine.requests) != 1 {
		t.Fatalf("engine requests = %d", len(f.engine.requests))
	}
	request := f.engine.requests[0]
	if request.StartingFEN != importStartFEN || request.Import == nil || request.Import.SourceFEN != importSourceFEN || strings.Join(request.Import.MovesSAN, " ") != "e4 e5" {
		t.Fatalf("the engine request lost the import: %+v / %+v", request, request.Import)
	}
	if len(f.records.games) != 0 {
		t.Fatalf("an imported game was recorded for the boards: %+v", f.records.games)
	}
	if _, ranked := board["board"]; ranked {
		t.Fatalf("an imported game named a board: %v", board["board"])
	}
	if board["status"] != "your-turn" || board["moveCount"] != 2 || board["importedMoveCount"] != 2 {
		t.Fatalf("board = %v", board)
	}
	input := board["input"].(map[string]any)
	if input["startingFen"] != importSourceFEN || input["moves"] != "e4 e5" || input["importedMoveCount"] != 2 || input["lastOpponentMove"] != "e5" || input["fen"] != importStartFEN {
		t.Fatalf("input = %v", input)
	}

	// Live moves follow the imported ones.
	f.matches.match.Moves = []online.Move{{Version: 2, Seat: online.SeatWhite, UCI: "g1f3", SAN: "Nf3"}, {Version: 3, Seat: online.SeatBlack, UCI: "b8c6", SAN: "Nc6"}}
	f.matches.match.PositionFEN = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"
	sess := f.sessionOf(t)
	later, err := f.server.board(context.Background(), sess)
	if err != nil {
		t.Fatal(err)
	}
	input = later["input"].(map[string]any)
	if later["moveCount"] != 4 || input["moves"] != "e4 e5 Nf3 Nc6" || input["startingFen"] != importSourceFEN || input["lastOpponentMove"] != "Nc6" {
		t.Fatalf("later board = %v, input = %v", later, input)
	}
}

// A game without an import is still recorded, and its input starts at the
// match's own starting position.
func TestStartGameStillRecordsAPlainGame(t *testing.T) {
	f := newImportFixture(t)
	board, err := f.start(t, map[string]any{"model_name": "Claude Opus 5.5"})
	if err != nil {
		t.Fatal(err)
	}
	if len(f.records.games) != 1 || board["board"] != "community" {
		t.Fatalf("a plain game was not recorded: games=%v board=%v", f.records.games, board["board"])
	}
	if f.engine.requests[0].Import != nil {
		t.Fatalf("a plain game carried an import: %+v", f.engine.requests[0].Import)
	}
	input := board["input"].(map[string]any)
	if input["startingFen"] != serverengine.StandardStartingPosition || input["moves"] != "" || board["moveCount"] != 0 {
		t.Fatalf("plain input = %v", input)
	}
	if _, ok := input["importedMoveCount"]; ok {
		t.Fatalf("a plain game reported imported moves: %v", input)
	}
	if _, ok := input["lastOpponentMove"]; ok {
		t.Fatalf("a fresh plain game reported an opponent move: %v", input)
	}
}

// A shared game validates the position with the rules process and stores the
// opening with the match.
func TestStartGameStoresTheImportedOpeningInASharedGame(t *testing.T) {
	f := newImportFixture(t)
	board, err := f.start(t, importArgs(map[string]any{"opponent": "human", "defer_join": true}))
	if err != nil {
		t.Fatal(err)
	}
	if len(f.matches.validated) != 1 || f.matches.validated[0].StartingFEN != importStartFEN || f.matches.validated[0].Import == nil {
		t.Fatalf("the shared setup was not validated: %+v", f.matches.validated)
	}
	if len(f.matches.created) != 1 || f.matches.created[0].Import == nil || strings.Join(f.matches.created[0].Import.MovesSAN, " ") != "e4 e5" {
		t.Fatalf("the shared setup lost the import: %+v", f.matches.created)
	}
	if len(f.records.games) != 0 || board["opponent_url"] == nil {
		t.Fatalf("records=%v board=%v", f.records.games, board)
	}
}

func TestStartGameRefusesAFinishedStartingPosition(t *testing.T) {
	finished := fmt.Errorf("%w: %w", online.ErrInvalidContract, online.ErrActionNotAllowed)

	shared := newImportFixture(t)
	shared.matches.validateErr = finished
	if _, err := shared.start(t, importArgs(map[string]any{"opponent": "agent"})); err == nil || !strings.Contains(err.Error(), "finished position") {
		t.Fatalf("shared err = %v", err)
	}
	if len(shared.matches.created) != 0 {
		t.Fatalf("a finished position created a shared match: %+v", shared.matches.created)
	}

	engine := newImportFixture(t)
	engine.engine.err = finished
	if _, err := engine.start(t, importArgs(nil)); err == nil || !strings.Contains(err.Error(), "finished position") {
		t.Fatalf("engine err = %v", err)
	}

	invalid := newImportFixture(t)
	invalid.matches.validateErr = online.ErrInvalidContract
	if _, err := invalid.start(t, importArgs(map[string]any{"opponent": "human"})); err == nil || !strings.Contains(err.Error(), "not a playable chess position") {
		t.Fatalf("invalid err = %v", err)
	}
}

func TestStartGameRefusesABadImportedPrefix(t *testing.T) {
	for name, test := range map[string]struct {
		args map[string]any
		want string
	}{
		"not-object":     {importArgs(map[string]any{"imported_prefix": "e4 e5"}), "must be an object"},
		"no-moves":       {importArgs(map[string]any{"imported_prefix": map[string]any{"starting_fen": importSourceFEN}}), "moves array"},
		"empty-moves":    {importArgs(map[string]any{"imported_prefix": map[string]any{"starting_fen": importSourceFEN, "moves": []any{}}}), "1 to 600"},
		"move-number":    {importArgs(map[string]any{"imported_prefix": map[string]any{"starting_fen": importSourceFEN, "moves": []any{"1.e4"}}}), "plain SAN"},
		"not-string":     {importArgs(map[string]any{"imported_prefix": map[string]any{"starting_fen": importSourceFEN, "moves": []any{7.0}}}), "must be a string"},
		"bad-source":     {importArgs(map[string]any{"imported_prefix": map[string]any{"starting_fen": "start", "moves": []any{"e4"}}}), "not valid"},
		"no-start":       {importArgs(map[string]any{"starting_fen": ""}), "needs starting_fen"},
		"with-invite":    {importArgs(map[string]any{"invite_code": "kinv_abc"}), "not ranked"},
		"too-many-moves": {importArgs(map[string]any{"imported_prefix": map[string]any{"starting_fen": importSourceFEN, "moves": anyMoves(601)}}), "1 to 600"},
	} {
		f := newImportFixture(t)
		if _, err := f.start(t, test.args); err == nil || !strings.Contains(err.Error(), test.want) {
			t.Fatalf("%s: err = %v, want %q", name, err, test.want)
		}
		if len(f.engine.requests) != 0 || len(f.matches.created) != 0 {
			t.Fatalf("%s: a game was created", name)
		}
	}
}

// The watch payload always names the starting position and names the
// imported opening only when there is one.
func TestWatchPayloadNamesTheImportedOpening(t *testing.T) {
	f := newImportFixture(t)
	if _, err := f.start(t, importArgs(nil)); err != nil {
		t.Fatal(err)
	}
	f.matches.match.Moves = []online.Move{{Version: 2, Seat: online.SeatWhite, UCI: "g1f3", SAN: "Nf3"}}
	payload := f.watch(t)
	if payload["startingFen"] != importStartFEN {
		t.Fatalf("startingFen = %v", payload["startingFen"])
	}
	if moves, _ := json.Marshal(payload["moves"]); string(moves) != `["Nf3"]` {
		t.Fatalf("moves = %s, want the live moves only", moves)
	}
	prefix, ok := payload["importedPrefix"].(map[string]any)
	if !ok || prefix["startingFen"] != importSourceFEN {
		t.Fatalf("importedPrefix = %v", payload["importedPrefix"])
	}
	if moves, _ := json.Marshal(prefix["moves"]); string(moves) != `["e4","e5"]` {
		t.Fatalf("importedPrefix.moves = %s", moves)
	}

	f.matches.match.Import = nil
	plain := f.watch(t)
	if plain["startingFen"] != importStartFEN {
		t.Fatalf("plain startingFen = %v", plain["startingFen"])
	}
	if _, ok := plain["importedPrefix"]; ok {
		t.Fatalf("a plain game named an imported opening: %v", plain["importedPrefix"])
	}
}

func (f importFixture) watch(t *testing.T) map[string]any {
	t.Helper()
	recorder := httptest.NewRecorder()
	f.server.watch(recorder, httptest.NewRequest("GET", "/v1/mcp?watch="+f.matches.match.MatchID, nil))
	if recorder.Code != 200 {
		t.Fatalf("watch status %d: %s", recorder.Code, recorder.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	return payload
}

// sessionOf returns the session that holds the fixture's game.
func (f importFixture) sessionOf(t *testing.T) *session {
	t.Helper()
	f.server.sessions.mu.Lock()
	defer f.server.sessions.mu.Unlock()
	for _, sess := range f.server.sessions.sessions {
		if sess.matchID == f.matches.match.MatchID {
			return sess
		}
	}
	t.Fatal("no session holds the game")
	return nil
}

func anyMoves(count int) []any {
	moves := make([]any, count)
	for index := range moves {
		moves[index] = "e4"
	}
	return moves
}
