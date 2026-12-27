// Package agentboards keeps the record of remote agent games and serves the
// verified, community and browser boards.
//
// A game is verified only when it was started with an invite code an
// operator issued for the official runner. Every other MCP game is a
// community result under a self-reported name. A browser result is the
// weakest record: the visitor's own device played and scored the game and
// nothing on the server checked it.
package agentboards

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/Kamkmgamer/kamkmchess/backend/agentname"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// The names of the boards Read serves.
const (
	BoardVerified   = "verified"
	BoardCommunity  = "community"
	BoardBrowser    = "browser"
	BoardHeadToHead = "head2head"
)

// Opponent kinds recorded in online_agent_games.
const (
	OpponentEngine = "engine"
	OpponentAgent  = "agent"
)

// ReasoningEfforts are the reasoning levels an agent may report for itself.
var ReasoningEfforts = map[string]bool{"low": true, "medium": true, "high": true, "xhigh": true, "max": true}

// results are the outcomes a browser report may claim, from the model's
// own perspective.
var results = map[string]bool{"win": true, "draw": true, "loss": true}

// ErrInvalidReport reports a browser result the validation rejects.
var ErrInvalidReport = errors.New("agentboards: the reported game is not valid")

// Store reads and writes the agent game records.
type Store struct {
	db *pgxpool.Pool
}

// New returns a store on the pool.
func New(db *pgxpool.Pool) *Store { return &Store{db: db} }

// Game is one recorded agent seat in a match.
type Game struct {
	MatchID         string
	AgentSeat       string
	ModelName       string
	ReasoningEffort string
	OpponentKind    string
	EngineThinkMs   int
	Runner          string
}

const codePrefix = "kinv_"

func hashCode(code string) []byte {
	sum := sha256.Sum256([]byte("kamkmchess/agent-invite/" + strings.TrimSpace(code)))
	return sum[:]
}

// InviteValid reports whether a code can still start a verified game. It
// does not spend a use.
func (s *Store) InviteValid(ctx context.Context, code string) (bool, error) {
	if !strings.HasPrefix(strings.TrimSpace(code), codePrefix) {
		return false, nil
	}
	var ok bool
	err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM online_agent_invites WHERE code_hash=$1 AND revoked_at IS NULL AND uses_left > 0)`, hashCode(code)).Scan(&ok)
	return ok, err
}

// Record stores a game. With a code it spends one use of the invite in the
// same transaction and marks the game verified; a code that ran out in the
// meantime leaves the game on the community board.
func (s *Store) Record(ctx context.Context, game Game, code string) (bool, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	var inviteID *string
	if strings.TrimSpace(code) != "" {
		var id string
		err = tx.QueryRow(ctx, `UPDATE online_agent_invites SET uses_left = uses_left - 1 WHERE code_hash=$1 AND revoked_at IS NULL AND uses_left > 0 RETURNING invite_id`, hashCode(code)).Scan(&id)
		if err == nil {
			inviteID = &id
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return false, err
		}
	}
	var runner *string
	if value := strings.TrimSpace(game.Runner); value != "" {
		runner = &value
	}
	var effort any
	if value := strings.TrimSpace(game.ReasoningEffort); ReasoningEfforts[value] {
		effort = value
	}
	opponentKind := OpponentEngine
	var engineThink any = game.EngineThinkMs
	if strings.TrimSpace(game.OpponentKind) == OpponentAgent {
		opponentKind = OpponentAgent
		engineThink = nil
	}
	if _, err = tx.Exec(ctx, `INSERT INTO online_agent_games(match_id,agent_seat,model_name,reasoning_effort,opponent_kind,engine_think_ms,verified,invite_id,runner) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (match_id, agent_seat) DO NOTHING`,
		game.MatchID, game.AgentSeat, game.ModelName, effort, opponentKind, engineThink, inviteID != nil, inviteID, runner); err != nil {
		return false, err
	}
	return inviteID != nil, tx.Commit(ctx)
}

// Report is one browser-reported game result for the browser board.
type Report struct {
	ClientGameID    string
	ModelName       string
	ReasoningEffort string
	EngineThinkMs   int
	Result          string
	MoveCount       int
}

var clientGameIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`)

// RecordClient stores one browser-reported result. The report is validated
// here, so every caller keeps the table's checks: a report outside its
// bounds is ErrInvalidReport, and a repeated client game id is stored once
// and quietly ignored after.
func (s *Store) RecordClient(ctx context.Context, report Report) error {
	stored, err := report.validated()
	if err != nil {
		return err
	}
	var effort any
	if stored.ReasoningEffort != "" {
		effort = stored.ReasoningEffort
	}
	_, err = s.db.Exec(ctx, `INSERT INTO agent_client_games(client_game_id,model_name,reasoning_effort,engine_think_ms,result,move_count) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (client_game_id) DO NOTHING`,
		stored.ClientGameID, stored.ModelName, effort, stored.EngineThinkMs, stored.Result, stored.MoveCount)
	return err
}

// validated returns the report in the shape the table stores, or
// ErrInvalidReport when the report is outside its bounds.
func (r Report) validated() (Report, error) {
	stored := Report{
		ClientGameID:    strings.TrimSpace(r.ClientGameID),
		ModelName:       agentname.Clean(r.ModelName),
		ReasoningEffort: strings.ToLower(strings.TrimSpace(r.ReasoningEffort)),
		EngineThinkMs:   r.EngineThinkMs,
		Result:          r.Result,
		MoveCount:       r.MoveCount,
	}
	switch {
	case !clientGameIDPattern.MatchString(stored.ClientGameID):
		return Report{}, ErrInvalidReport
	case stored.ModelName == "":
		return Report{}, ErrInvalidReport
	case stored.ReasoningEffort != "" && !ReasoningEfforts[stored.ReasoningEffort]:
		return Report{}, ErrInvalidReport
	case stored.EngineThinkMs < 100 || stored.EngineThinkMs > 10_000:
		return Report{}, ErrInvalidReport
	case !results[stored.Result]:
		return Report{}, ErrInvalidReport
	case stored.MoveCount < 0 || stored.MoveCount > 1000:
		return Report{}, ErrInvalidReport
	}
	return stored, nil
}

// IssueInvite creates an invite and returns its code. The code is shown once:
// only its hash is stored.
func (s *Store) IssueInvite(ctx context.Context, label string, uses int) (string, string, error) {
	if uses <= 0 || strings.TrimSpace(label) == "" {
		return "", "", errors.New("agentboards: an invite needs a label and at least one use")
	}
	var raw [24]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", "", err
	}
	var id [8]byte
	if _, err := rand.Read(id[:]); err != nil {
		return "", "", err
	}
	code := codePrefix + hex.EncodeToString(raw[:])
	inviteID := "inv_" + hex.EncodeToString(id[:])
	_, err := s.db.Exec(ctx, `INSERT INTO online_agent_invites(invite_id,code_hash,label,uses_left) VALUES($1,$2,$3,$4)`, inviteID, hashCode(code), strings.TrimSpace(label), uses)
	return inviteID, code, err
}

// Level names Stockfish's strength band on the boards.
func Level(thinkMs int) string {
	switch {
	case thinkMs < 500:
		return "casual"
	case thinkMs < 3000:
		return "club"
	default:
		return "strong"
	}
}

// EstimateElo calculates a Bayesian-smoothed Elo performance estimate from a
// model's score against the calibrated Stockfish band or model peer pool.
func EstimateElo(level string, wins, draws, losses int) int {
	total := wins + draws + losses
	if total <= 0 {
		return 0
	}
	base := 2500.0
	switch level {
	case "casual":
		base = 2100.0
	case "club":
		base = 2500.0
	case "strong":
		base = 2900.0
	case "agents", "vs-models":
		base = 1600.0
	}
	// Laplace smoothing (+0.5 / +1.0) keeps 100% and 0% records finite and sensible.
	p := (float64(wins) + 0.5*float64(draws) + 0.5) / (float64(total) + 1.0)
	delta := 400.0 * math.Log10(p/(1.0-p))
	return int(math.Round(base + delta))
}

// Row is one model at one level and one reasoning effort. An empty effort
// holds games whose effort was never reported.
type Row struct {
	Model           string  `json:"model"`
	ReasoningEffort string  `json:"reasoningEffort"`
	Level           string  `json:"level"`
	Games           int     `json:"games"`
	Wins            int     `json:"wins"`
	Draws           int     `json:"draws"`
	Losses          int     `json:"losses"`
	Score           float64 `json:"score"`
	EstimatedElo    int     `json:"estimatedElo,omitempty"`
	RecentMatchID   string  `json:"recentMatchId,omitempty"`
}

// Board is one board.
type Board struct {
	Board     string    `json:"board"`
	Rows      []Row     `json:"rows"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// Read aggregates the finished games of one board. Aborted games are left
// out: an abort is unscored. An unknown board name is the community board.
func (s *Store) Read(ctx context.Context, board string) (Board, error) {
	name := board
	if name != BoardVerified && name != BoardBrowser && name != BoardHeadToHead {
		name = BoardCommunity
	}
	query, args := boardQuery(name)
	rows, err := s.db.Query(ctx, query, args...)
	if err != nil {
		return Board{}, err
	}
	defer rows.Close()
	result := Board{Board: name, Rows: []Row{}, UpdatedAt: time.Now().UTC()}
	for rows.Next() {
		var row Row
		if err = rows.Scan(&row.Model, &row.ReasoningEffort, &row.Level, &row.Games, &row.Wins, &row.Draws, &row.Losses, &row.RecentMatchID); err != nil {
			return Board{}, err
		}
		row.Score = (float64(row.Wins) + 0.5*float64(row.Draws)) / float64(row.Games)
		row.EstimatedElo = EstimateElo(row.Level, row.Wins, row.Draws, row.Losses)
		result.Rows = append(result.Rows, row)
	}
	return result, rows.Err()
}

// boardQuery picks the aggregation of one board with its arguments: all MCP
// games (both agent-vs-agent and agent-vs-engine) for the community and
// verified boards, and browser-reported games for the browser board. All
// reasoning efforts of a model are combined into a single row, losses against
// Stockfish are excluded on the MCP boards so engine matches do not penalize
// win rates, models with fewer than two counted games are excluded, and rows
// rank by score first, then wins, draws, fewer losses, and total games.
func boardQuery(name string) (query string, args []any) {
	if name == BoardBrowser {
		return `SELECT model_name,
				'' AS effort,
				CASE WHEN engine_think_ms < 500 THEN 'casual' WHEN engine_think_ms < 3000 THEN 'club' ELSE 'strong' END AS level,
				count(*),
				count(*) FILTER (WHERE result = 'win'),
				count(*) FILTER (WHERE result = 'draw'),
				count(*) FILTER (WHERE result = 'loss'),
				''::text
			FROM agent_client_games
			GROUP BY 1, 3
			HAVING count(*) >= 2
			ORDER BY (count(*) FILTER (WHERE result = 'win') + 0.5 * count(*) FILTER (WHERE result = 'draw'))::float / count(*) DESC,
				count(*) FILTER (WHERE result = 'win') DESC,
				count(*) FILTER (WHERE result = 'draw') DESC,
				count(*) FILTER (WHERE result = 'loss') ASC,
				count(*) DESC, 1, 3
			LIMIT 200`, nil
	}
	filter := "g.verified = $1"
	args = []any{name == BoardVerified}
	if name == BoardHeadToHead {
		filter = "g.opponent_kind = 'agent'"
		args = nil
	}
	return `SELECT g.model_name,
			'' AS effort,
			CASE
				WHEN count(*) FILTER (WHERE g.opponent_kind = 'agent') > 0
				 AND count(*) FILTER (WHERE g.opponent_kind = 'engine') > 0 THEN 'all'
				WHEN count(*) FILTER (WHERE g.opponent_kind = 'agent') > 0 THEN 'agents'
				WHEN min(g.engine_think_ms) < 500 AND max(g.engine_think_ms) < 500 THEN 'casual'
				WHEN min(g.engine_think_ms) >= 500 AND max(g.engine_think_ms) < 3000 THEN 'club'
				WHEN min(g.engine_think_ms) >= 3000 THEN 'strong'
				ELSE 'stockfish'
			END AS level,
			count(*),
			count(*) FILTER (WHERE m.result->>'winner' = g.agent_seat),
			count(*) FILTER (WHERE m.result->>'kind' = 'draw'),
			count(*) FILTER (WHERE m.result->>'winner' IS NOT NULL AND m.result->>'winner' <> g.agent_seat),
			(array_agg(g.match_id ORDER BY m.updated_at DESC, g.match_id DESC))[1]
		FROM online_agent_games g JOIN online_matches m ON m.match_id = g.match_id
		WHERE ` + filter + `
			AND m.status = 'completed'
			AND m.result->>'kind' <> 'abort'
			AND NOT (g.opponent_kind = 'engine' AND m.result->>'winner' IS NOT NULL AND m.result->>'winner' <> g.agent_seat)
		GROUP BY 1
		HAVING count(*) >= 2
		ORDER BY (count(*) FILTER (WHERE m.result->>'winner' = g.agent_seat) + 0.5 * count(*) FILTER (WHERE m.result->>'kind' = 'draw'))::float / count(*) DESC,
			count(*) FILTER (WHERE m.result->>'winner' = g.agent_seat) DESC,
			count(*) FILTER (WHERE m.result->>'kind' = 'draw') DESC,
			count(*) FILTER (WHERE m.result->>'winner' IS NOT NULL AND m.result->>'winner' <> g.agent_seat) ASC,
			count(*) DESC, 1
		LIMIT 200`, args
}
