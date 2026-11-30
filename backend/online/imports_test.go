package online

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
)

const importStartFEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

func importSetup(imported *MatchImport) CreateMatchSetup {
	agent, engine := "Agent", "Stockfish"
	return CreateMatchSetup{
		Variant:     "orthodox",
		StartingFEN: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2",
		TimeControl: TimeControl{StartingTimeMs: 60_000},
		Seats: CreateMatchSeats{
			White: CreateSeat{Participant: ParticipantRef{Kind: ParticipantGuest, ID: "mcp-agent:a"}, PublicLabel: "Agent", Control: SeatControl{Kind: ControlAgent, ModelLabel: &agent}},
			Black: CreateSeat{Participant: ParticipantRef{Kind: ParticipantGuest, ID: "server-engine:1000:ab"}, PublicLabel: "Stockfish", Control: SeatControl{Kind: ControlEngine, ModelLabel: &engine}},
		},
		Import: imported,
	}
}

func TestMatchImportAcceptsStrictSAN(t *testing.T) {
	moves := []string{
		"e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "O-O", "Nf6", "Re1", "b5", "exd5", "Qxd8+",
		"Rae1", "N1f3", "Qh4xe1#", "e8=Q+", "bxa8=N#", "O-O-O#", "Kxe2", "h1=R",
	}
	if err := (MatchImport{SourceFEN: importStartFEN, MovesSAN: moves}).Validate(); err != nil {
		t.Fatalf("valid SAN refused: %v", err)
	}
	if err := (MatchImport{SourceFEN: importStartFEN, MovesSAN: make600("e4")}).Validate(); err != nil {
		t.Fatalf("600 moves refused: %v", err)
	}
}

func TestMatchImportRefusesNonSAN(t *testing.T) {
	for _, san := range []string{
		"", " e4", "e4 ", "1.e4", "e4!", "Nf3?", "e9", "i4", "Ke", "0-0", "e8=K", "exd", "Pe4", "nf3",
		"e4 e5", "e2e4", "O-O-O-O", "e4++", "Nf3\n", "e4\x00",
	} {
		err := (MatchImport{SourceFEN: importStartFEN, MovesSAN: []string{"e4", san}}).Validate()
		if !errors.Is(err, ErrInvalidContract) {
			t.Fatalf("SAN %q accepted (err=%v)", san, err)
		}
	}
}

func TestMatchImportBoundsTheMoveCount(t *testing.T) {
	for name, moves := range map[string][]string{"none": nil, "empty": {}} {
		if err := (MatchImport{SourceFEN: importStartFEN, MovesSAN: moves}).Validate(); !errors.Is(err, ErrInvalidContract) {
			t.Fatalf("%s: err = %v", name, err)
		}
	}
	if err := (MatchImport{SourceFEN: importStartFEN, MovesSAN: append(make600("e4"), "e5")}).Validate(); !errors.Is(err, ErrInvalidContract) {
		t.Fatalf("601 moves accepted: %v", err)
	}
}

func TestMatchImportRefusesABadSourceFEN(t *testing.T) {
	for _, fen := range []string{
		"", "not a fen", "8/8/8/8/8/8/8/8 x - - 0 1", "rnbqkbnr/pppppppp w KQkq",
		"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR\tw KQkq - 0 1", strings.Repeat("8", 125) + " w - - 0 1",
	} {
		if err := (MatchImport{SourceFEN: fen, MovesSAN: []string{"e4"}}).Validate(); !errors.Is(err, ErrInvalidContract) {
			t.Fatalf("FEN %q accepted (err=%v)", fen, err)
		}
	}
}

// The setup validates its import, and a setup without one marshals exactly as
// before, so the fingerprint of an existing operation does not change.
func TestCreateMatchSetupCarriesTheImport(t *testing.T) {
	if err := importSetup(nil).Validate(); err != nil {
		t.Fatalf("setup without import refused: %v", err)
	}
	if err := importSetup(&MatchImport{SourceFEN: importStartFEN, MovesSAN: []string{"e4", "e5"}}).Validate(); err != nil {
		t.Fatalf("setup with import refused: %v", err)
	}
	if err := importSetup(&MatchImport{SourceFEN: importStartFEN, MovesSAN: []string{"1.e4"}}).Validate(); !errors.Is(err, ErrInvalidContract) {
		t.Fatalf("setup with a bad import accepted: %v", err)
	}
	plain, err := json.Marshal(importSetup(nil))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(plain), "import") {
		t.Fatalf("a setup without import changed its wire form: %s", plain)
	}

	setup := importSetup(&MatchImport{SourceFEN: importStartFEN, MovesSAN: []string{"e4", "e5"}})
	cmd := Command{SchemaVersion: ContractsSchemaVersion, MatchID: "match-import-0001", OperationID: "operation-0001", Seat: SeatWhite, ControlEpoch: 1,
		Action: Action{Kind: ActionCreateMatch, CreateMatch: &setup}}
	raw, err := json.Marshal(cmd)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParseCommand(raw)
	if err != nil {
		t.Fatalf("command with import did not round-trip: %v", err)
	}
	got := parsed.Action.CreateMatch.Import
	if got == nil || got.SourceFEN != importStartFEN || strings.Join(got.MovesSAN, " ") != "e4 e5" {
		t.Fatalf("import lost in the round trip: %+v", got)
	}
}

// The stored moves are checked by the database with the same expression.
func TestMigrationChecksTheSameSANExpression(t *testing.T) {
	sql, err := os.ReadFile("../migrations/0030_online_match_imports.sql")
	if err != nil {
		t.Fatal(err)
	}
	core := strings.TrimSuffix(strings.TrimPrefix(strictSANPattern.String(), "^"), "$")
	if !strings.Contains(string(sql), "'^"+core+"( "+core+")*$'") {
		t.Fatalf("migration 0030 does not check moves with %s", core)
	}
	if !strings.Contains(string(sql), "BETWEEN 1 AND 600") || MaxImportedMoves != 600 {
		t.Fatal("the migration and the contract disagree on the move bound")
	}
}

func make600(san string) []string {
	moves := make([]string, MaxImportedMoves)
	for index := range moves {
		moves[index] = san
	}
	return moves
}
