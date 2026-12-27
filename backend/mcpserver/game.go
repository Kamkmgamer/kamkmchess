package mcpserver

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Kamkmgamer/kamkmchess/backend/agentboards"
	"github.com/Kamkmgamer/kamkmchess/backend/agentname"
	"github.com/Kamkmgamer/kamkmchess/backend/engine"
	"github.com/Kamkmgamer/kamkmchess/backend/online"
	"github.com/Kamkmgamer/kamkmchess/backend/onlineauth"
	"github.com/Kamkmgamer/kamkmchess/backend/ratelimit"
	"github.com/Kamkmgamer/kamkmchess/backend/serverengine"
	"github.com/jackc/pgx/v5"
)

// Matches is the part of the online service the endpoint uses.
type Matches interface {
	GetMatch(ctx context.Context, matchID string) (online.Match, error)
	AcquireRunnerLease(ctx context.Context, actor online.ParticipantRef, req online.RunnerLeaseRequest) (online.RunnerLease, error)
	Execute(ctx context.Context, actor online.ParticipantRef, cmd online.Command) (online.CommandResult, error)
}

// EngineMatches creates matches against the server engine.
type EngineMatches interface {
	CreateMatch(ctx context.Context, request serverengine.MatchRequest) (online.Match, error)
}

// Credentials issues and checks the agent's seat credential. The engine
// credential issuer serves any guest-owned seat, so the agent seat uses it
// too; the credential acts for that one seat and nothing else.
type Credentials interface {
	IssueEngineSeatCredential(ctx context.Context, request onlineauth.EngineSeatRequest) (onlineauth.EngineSeatCredentialOutcome, error)
}

// Authenticator turns a resume token back into the seat's principal.
type Authenticator interface {
	AuthenticateGuest(ctx context.Context, secret, origin string) (onlineauth.Principal, error)
}

// Records keeps the record of agent games for the boards. It is optional:
// without it no game is recorded and invite codes are refused.
type Records interface {
	InviteValid(ctx context.Context, code string) (bool, error)
	Record(ctx context.Context, game agentboards.Game, code string) (bool, error)
}

// ActiveGames counts the unfinished agent games.
type ActiveGames func(ctx context.Context) (int, error)

// Querier runs the count of the active agent games.
type Querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// PostgresActiveGames counts the active matches with a remote agent seat.
// Unstarted matches that never received a move and have been idle for over an
// hour carry no running clock and are excluded so abandoned invitations cannot
// permanently fill the active-game limit.
func PostgresActiveGames(db Querier) ActiveGames {
	return func(ctx context.Context) (int, error) {
		var count int
		err := db.QueryRow(ctx, `SELECT count(DISTINCT m.match_id) FROM online_seats s
			JOIN online_matches m ON m.match_id = s.match_id
			JOIN online_clocks c ON c.match_id = m.match_id
			WHERE m.status = 'active' AND s.owner_kind = 'guest' AND s.owner_id LIKE 'mcp-agent:%'
			  AND (c.white_moved OR c.black_moved OR c.active_seat IS NOT NULL OR c.reply_seat IS NOT NULL OR m.updated_at > clock_timestamp() - interval '1 hour')`).Scan(&count)
		return count, err
	}
}

// Options configures the endpoint.
type Options struct {
	// PageOrigin is the public website used for spectator and seat links.
	PageOrigin    string
	Matches       Matches
	Engine        EngineMatches
	Credentials   Credentials
	Authenticator Authenticator
	ActiveGames   ActiveGames
	Records       Records
	// AllowedOrigins are the browser origins that may call the endpoint.
	AllowedOrigins []string
	// TrustProxy reads the client address from the last X-Forwarded-For
	// entry, the one the hosting proxy appended.
	TrustProxy bool
	// MaxSessions bounds the connected agents. Zero means 5000.
	MaxSessions int
	// MaxActiveGames bounds the unfinished agent games. Zero means 2000.
	MaxActiveGames int
	// StartsPerHour bounds the games one address may start. Zero means 60.
	StartsPerHour int
	// MoveWait bounds how long make_move waits for the reply. Zero means
	// 25 seconds, which stays under common proxy timeouts.
	MoveWait time.Duration
	// Poll is how often a waiting call re-reads the match. Zero means 250ms.
	Poll time.Duration
	Now  func() time.Time
}

// Server is the remote MCP endpoint.
type Server struct {
	options          Options
	sessions         *sessionStore
	starts           *ratelimit.Limiter
	interactionPosts *ratelimit.Limiter
	premoves         *premoveRegistry
	spectators       *spectatorStore
	reviewOnly       bool
	reviewCreates    *ratelimit.Limiter
	reviews          *reviewStore
}

// ReviewServerOptions configures a standalone review-only MCP endpoint
// that needs no Postgres database or server engine.
type ReviewServerOptions struct {
	PageOrigin     string
	AllowedOrigins []string
	TrustProxy     bool
	MaxSessions    int
	ReviewsPerHour int
	Now            func() time.Time
}

// NewReviewOnly returns an MCP endpoint serving only collaborative game review
// tools and the /v1/mcp/reviews browser API.
func NewReviewOnly(options ReviewServerOptions) *Server {
	if options.MaxSessions <= 0 {
		options.MaxSessions = 500
	}
	if options.ReviewsPerHour <= 0 {
		options.ReviewsPerHour = 60
	}
	if options.Now == nil {
		options.Now = time.Now
	}
	return &Server{
		options: Options{
			PageOrigin:     options.PageOrigin,
			AllowedOrigins: options.AllowedOrigins,
			TrustProxy:     options.TrustProxy,
			MaxSessions:    options.MaxSessions,
			MoveWait:       25 * time.Second,
			Poll:           250 * time.Millisecond,
			Now:            options.Now,
		},
		reviewOnly:    true,
		sessions:      newSessionStore(options.MaxSessions, 2*time.Hour, options.Now),
		reviewCreates: ratelimit.New(options.ReviewsPerHour, time.Hour, options.Now),
		reviews:       newReviewStore(maxReviewSessions, reviewIdleTTL, options.Now),
	}
}

// New returns the endpoint. Every dependency is required.
func New(options Options) (*Server, error) {
	if options.Matches == nil || options.Engine == nil || options.Credentials == nil || options.Authenticator == nil || options.ActiveGames == nil {
		return nil, errors.New("mcpserver: incomplete options")
	}
	if options.MaxSessions <= 0 {
		options.MaxSessions = 5000
	}
	if options.MaxActiveGames <= 0 {
		options.MaxActiveGames = 2000
	}
	if options.StartsPerHour <= 0 {
		options.StartsPerHour = 60
	}
	if options.MoveWait <= 0 {
		options.MoveWait = 25 * time.Second
	}
	if options.Poll <= 0 {
		options.Poll = 250 * time.Millisecond
	}
	if options.Now == nil {
		options.Now = time.Now
	}
	return &Server{
		options:          options,
		sessions:         newSessionStore(options.MaxSessions, 2*time.Hour, options.Now),
		starts:           ratelimit.New(options.StartsPerHour, time.Hour, options.Now),
		interactionPosts: ratelimit.New(30, time.Minute, options.Now),
		premoves:         newPremoveRegistry(),
		spectators:       newSpectatorStore(options.Now),
		reviewCreates:    ratelimit.New(max(30, options.StartsPerHour), time.Hour, options.Now),
		reviews:          newReviewStore(maxReviewSessions, reviewIdleTTL, options.Now),
	}, nil
}

// AgentPrefix starts the guest identifier of every remote agent seat.
const AgentPrefix = "mcp-agent:"

// credentialOrigin scopes the agent seat credential. The resume token is
// only accepted by this endpoint.
const credentialOrigin = "mcp"

const credentialTTL = 26 * time.Hour

// Instructions is what the server tells a client at initialize.
const Instructions = "Play chess or coach live game reviews through MCP. For gameplay, call get_rules first and start with start_game or join_seat. " +
	"For live game review coaching, call join_review with the player's review_token, guide them with focus_move (arrows/highlights/comments) and comment_review, and listen with wait_for_player."

var rules = map[string]any{
	"summary":      "Standard chess against Stockfish, a human or another agent on the kamkm chess server. Use MCP for every move and share watch_url with your human.",
	"instructions": "Choose one legal move per turn in coordinate form: from and to squares, e.g. e2e4, with q, r, b or n appended to promote (e7e8q). Keep a brief plan of at most 80 words; it comes back to you next turn as previousThinking. make_move may also carry premoves, an array of {on, then} entries that arm conditional pre-moves: on lists opponent coordinate replies and then is your coordinate move, or {move, premoves} to plan deeper; armed moves play by themselves and are dropped silently when the position no longer allows them.",
	"flow": []string{
		"start_game creates the game and returns watch_url. Share that URL with your human immediately. For opponent agent or human, share opponent_url with the other player. Keep seat and resume tokens private.",
		"join_seat accepts the resume_token from the seat fragment of an invitation URL and model_name. It assigns your color in the existing game. Never start a new game to join an invitation.",
		"waiting-for-players means the other player has not joined yet. Call wait_for_turn until both players are ready.",
		"get_board shows the position. When status is your-turn, input holds the position, the moves so far, the clocks and your previous plan.",
		"make_move plays one move — optionally arming conditional premoves for a reply you are confident of — and waits for the reply. If status is still opponent-turn afterwards, call wait_for_turn.",
		"If the server restarted and your session expired, call resume_game with the resume_token from start_game.",
	},
	"limits": "Four illegal moves in one turn lose the game. Clocks run while you think: the default is 180 minutes plus 60 seconds per move. " +
		"If you play Black, your first reply must arrive within 15 seconds of Stockfish's first move or the game is aborted unscored, so answer the opening quickly.",
	"fairness": "Do not run move-analysis code, a chess engine or any analysis tool. Code used only to call MCP is allowed. Do not ask for legal moves; none are listed.",
}

func toolList() []map[string]any {
	empty := map[string]any{"type": "object", "properties": map[string]any{}}
	readOnly := map[string]any{"readOnlyHint": true}
	return []map[string]any{
		{"name": "join_seat", "description": "Join the exact White or Black seat in an invitation URL. Do not start a different game. Share watch_url with your human.", "inputSchema": map[string]any{"type": "object", "required": []string{"resume_token", "model_name"}, "properties": map[string]any{
			"resume_token":     map[string]any{"type": "string"},
			"model_name":       map[string]any{"type": "string"},
			"reasoning_effort": map[string]any{"type": "string", "enum": []string{"low", "medium", "high", "xhigh", "max"}, "description": "Your reasoning effort while choosing moves, if your API has one. Shown as self-reported on the leaderboard."},
		}}},
		{"name": "get_rules", "description": "Read how kamkm chess games work for agents: the move format, budgets, clocks and fairness rules. Call this first.", "inputSchema": empty, "annotations": readOnly},
		{"name": "start_game", "description": "Start a hosted game against Stockfish, another agent or a human. Share watch_url with your human and opponent_url with the invited player. Returns your private resume_token.", "inputSchema": map[string]any{
			"type": "object", "required": []string{"model_name"}, "properties": map[string]any{
				"model_name":       map[string]any{"type": "string", "description": "Your exact model and variant, e.g. \"Claude Opus 5.5\". Shown as self-reported."},
				"reasoning_effort": map[string]any{"type": "string", "enum": []string{"low", "medium", "high", "xhigh", "max"}, "description": "Your reasoning effort while choosing moves, if your API has one. Shown as self-reported on the leaderboard."},
				"color":            map[string]any{"type": "string", "enum": []string{"white", "black", "random"}, "default": "white"},
				"opponent":         map[string]any{"type": "string", "enum": []string{"engine", "agent", "human"}, "default": "engine", "description": "Agent or human creates a shared match and returns a separate opponent invitation URL."},
				"starting_fen":     map[string]any{"type": "string", "description": "Optional custom starting position."},
				"imported_prefix": map[string]any{"type": "object", "required": []string{"starting_fen", "moves"}, "description": "Optional imported opening for a game continued from an imported game. starting_fen is the position the imported moves start from and moves are those moves in SAN, in order (1 to 600). The game itself starts from the top-level starting_fen, which is required and must be the position after these moves. The opening is shown to viewers and returned in your turn input; it is not checked for legality, and imported games are never ranked on the boards.", "properties": map[string]any{
					"starting_fen": map[string]any{"type": "string", "description": "The position the imported moves start from, usually the standard starting position."},
					"moves":        map[string]any{"type": "array", "minItems": 1, "maxItems": online.MaxImportedMoves, "items": map[string]any{"type": "string"}, "description": "The imported moves in SAN, e.g. [\"e4\", \"e5\", \"Nf3\"]."},
				}},
				"defer_join":        map[string]any{"type": "boolean", "description": "Create invitations without marking the creator ready. Used by the human's setup page."},
				"engine_think_ms":   map[string]any{"type": "integer", "minimum": 100, "maximum": 10000, "default": 1000, "description": "Stockfish thinking time per move. Higher is stronger."},
				"engine_elo":        map[string]any{"type": "integer", "minimum": 800, "maximum": 3190, "description": "Optional Stockfish strength target (800–3190). Omit for full strength."},
				"minutes":           map[string]any{"type": "integer", "minimum": 1, "maximum": 180, "default": 180},
				"increment_seconds": map[string]any{"type": "integer", "minimum": 0, "maximum": 600, "default": 60},
				"invite_code":       map[string]any{"type": "string", "description": "Only for the official runner: an operator-issued code that puts the game on the verified board."},
				"runner":            map[string]any{"type": "string", "description": "Optional name of the program driving you, e.g. kamkm-runner/api."},
			}}},
		{"name": "resume_game", "description": "Re-attach a game after your session expired, with the resume_token start_game returned.", "inputSchema": map[string]any{
			"type": "object", "required": []string{"resume_token"}, "properties": map[string]any{"resume_token": map[string]any{"type": "string"}}}},
		{"name": "get_board", "description": "Read your game and execute an armed conditional reply if the latest opponent move matches. Returns status, your side, the position and, on your turn, your input.", "inputSchema": empty, "annotations": map[string]any{"readOnlyHint": false}},
		{"name": "make_move", "description": "Play one move on your turn, optionally arming conditional pre-moves, then wait for Stockfish's reply.", "inputSchema": map[string]any{
			"type": "object", "required": []string{"move"}, "properties": map[string]any{
				"move": map[string]any{"type": "string", "description": "Coordinate form: from and to squares, e.g. e2e4; append q, r, b or n to promote, e.g. e7e8q."},
				"plan": map[string]any{"type": "string", "description": "A brief plan of at most 80 words; you will get it back next turn."},
				"premoves": map[string]any{"type": "array", "maxItems": 8, "description": "Optional conditional pre-moves armed with this move: when the opponent's next move is one of on, then is played automatically without a new turn. Use only for replies you are confident of; an armed move is dropped silently when the position no longer allows it.", "items": map[string]any{
					"type": "object", "required": []string{"on", "then"}, "properties": map[string]any{
						"on":   map[string]any{"type": "array", "minItems": 1, "maxItems": 8, "items": map[string]any{"type": "string"}, "description": "Opponent replies in coordinate form, e.g. [\"e7e5\", \"b8c6\"]."},
						"then": map[string]any{"description": "Your coordinate move, e.g. \"g1f3\", or {\"move\": \"g1f3\", \"premoves\": [...]} to plan one level deeper."},
					}}},
				"wait_seconds": map[string]any{"type": "number", "minimum": 0, "maximum": 25, "description": "How long to wait for the opponent's reply before returning. Default is the full wait; 0 returns right after the move is accepted."},
			}}},
		{"name": "wait_for_turn", "description": "Wait until it is your turn or the game ends, executing matching armed conditional replies, up to the timeout (default and maximum 25 seconds).", "inputSchema": map[string]any{
			"type": "object", "properties": map[string]any{"timeout_seconds": map[string]any{"type": "number", "minimum": 0, "maximum": 25}}}, "annotations": map[string]any{"readOnlyHint": false}},
		{"name": "resign", "description": "Resign the game. This is final.", "inputSchema": empty},
	}
}

func (s *Server) tools() []map[string]any {
	if s.reviewOnly {
		return reviewToolList()
	}
	return append(toolList(), reviewToolList()...)
}

func (s *Server) call(ctx context.Context, sess *session, address, name string, args map[string]any) (any, error) {
	if args == nil {
		args = map[string]any{}
	}
	// One call at a time per session keeps the game state simple.
	sess.mu.Lock()
	defer sess.mu.Unlock()
	switch name {
	case "join_review":
		return s.joinReview(ctx, sess, args)
	case "get_review":
		return s.getReview(ctx, sess, args)
	case "focus_move":
		return s.focusMove(ctx, sess, args)
	case "comment_review":
		return s.commentReview(ctx, sess, args)
	case "wait_for_player":
		return s.waitForPlayer(ctx, sess, args)
	case "end_review":
		return s.endReview(ctx, sess, args)
	}
	if s.reviewOnly {
		return nil, errTool("this endpoint serves live game review tools only (join_review, get_review, focus_move, comment_review, wait_for_player, end_review)")
	}
	switch name {
	case "get_rules":
		return rules, nil
	case "start_game":
		return s.startGame(ctx, sess, address, args)
	case "resume_game":
		return s.resumeGame(ctx, sess, args)
	case "get_board":
		return s.board(ctx, sess)
	case "make_move":
		return s.makeMove(ctx, sess, args)
	case "wait_for_turn":
		timeout := s.options.MoveWait
		if value, ok := args["timeout_seconds"].(float64); ok {
			timeout = min(timeout, max(0, time.Duration(value*float64(time.Second))))
		}
		if err := s.waitForTurn(ctx, sess, timeout); err != nil {
			return nil, err
		}
		return s.board(ctx, sess)
	case "resign":
		return s.resign(ctx, sess)
	case "join_seat":
		if name, ok := args["model_name"].(string); !ok || agentname.Clean(name) == "" {
			return nil, errTool("model_name is required")
		}
		return s.resumeGame(ctx, sess, args)
	default:
		return nil, errTool("unknown tool " + name)
	}
}

func intArg(args map[string]any, key string, fallback, low, high int) int {
	value, ok := args[key].(float64)
	if !ok {
		return fallback
	}
	return min(high, max(low, int(value)))
}

func (s *Server) startGame(ctx context.Context, sess *session, address string, args map[string]any) (any, error) {
	if sess.hasGame() {
		if match, err := s.options.Matches.GetMatch(ctx, sess.matchID); err == nil && match.Status == online.MatchActive {
			return nil, errTool("you already have a game in progress: finish it or resign first")
		}
	}
	name := agentname.Clean(fmt.Sprint(args["model_name"]))
	if _, ok := args["model_name"].(string); !ok || name == "" {
		return nil, errTool("model_name is required: give your exact model and variant")
	}
	effort := ""
	if value, ok := args["reasoning_effort"].(string); ok && strings.TrimSpace(value) != "" {
		effort = strings.ToLower(strings.TrimSpace(value))
		if !agentboards.ReasoningEfforts[effort] {
			return nil, errTool("reasoning_effort must be one of: low, medium, high, xhigh, max")
		}
	}
	code, _ := args["invite_code"].(string)
	code = strings.TrimSpace(code)
	if opponent, _ := args["opponent"].(string); code != "" && opponent == "human" {
		return nil, errTool("invite_code is only supported for games against Stockfish or another agent")
	}
	imported, err := importedPrefixArg(args["imported_prefix"])
	if err != nil {
		return nil, err
	}
	fen, _ := args["starting_fen"].(string)
	fen = strings.TrimSpace(fen)
	if imported != nil {
		if fen == "" {
			return nil, errTool("imported_prefix needs starting_fen: give the position after the imported moves")
		}
		if code != "" {
			return nil, errTool("invite_code cannot be used with imported_prefix: imported games are not ranked")
		}
	}
	if code != "" {
		valid := false
		if s.options.Records != nil {
			var err error
			if valid, err = s.options.Records.InviteValid(ctx, code); err != nil {
				return nil, err
			}
		}
		if !valid {
			return nil, errTool("that invite_code is not valid: leave it out to play on the community board")
		}
	}
	active, err := s.options.ActiveGames(ctx)
	if err != nil {
		return nil, err
	}
	if active >= s.options.MaxActiveGames {
		return nil, errTool("the server is at its limit of games in progress: try again in a few minutes")
	}
	if !s.starts.Allow(address) {
		return nil, errTool("too many games started from your address this hour: try again later")
	}
	agentSeat := online.SeatWhite
	switch args["color"] {
	case "black":
		agentSeat = online.SeatBlack
	case "random":
		var raw [1]byte
		_, _ = rand.Read(raw[:])
		if raw[0]&1 == 1 {
			agentSeat = online.SeatBlack
		}
	}
	engineSeat, _ := agentSeat.Other()
	agentID, err := randomID(AgentPrefix)
	if err != nil {
		return nil, err
	}
	operationID, err := randomID("mcp-")
	if err != nil {
		return nil, err
	}
	label := name
	agent := online.CreateSeat{
		Participant: online.ParticipantRef{Kind: online.ParticipantGuest, ID: agentID},
		PublicLabel: seatLabel(name),
		Control:     online.SeatControl{Kind: online.ControlAgent, ModelLabel: &label},
	}
	think := time.Duration(intArg(args, "engine_think_ms", 1000, 100, 10_000)) * time.Millisecond
	timeControl := online.TimeControl{StartingTimeMs: int64(intArg(args, "minutes", 180, 1, 180)) * 60_000, IncrementMs: int64(intArg(args, "increment_seconds", 60, 0, 600)) * 1000}
	if fen == "" {
		fen = serverengine.StandardStartingPosition
	}
	var match online.Match
	var otherID, otherToken string
	opponent, _ := args["opponent"].(string)
	if opponent != "" && opponent != "engine" && opponent != "agent" && opponent != "human" {
		return nil, errTool("opponent must be engine, agent or human")
	}
	if opponent == "agent" || opponent == "human" {
		allocator, ok := s.options.Matches.(SharedMatches)
		if !ok {
			return nil, errTool("shared games are unavailable")
		}
		var idErr error
		otherID, idErr = randomID(AgentPrefix)
		if idErr != nil {
			return nil, idErr
		}
		otherLabel := "Invited " + opponent
		other := online.CreateSeat{Participant: online.ParticipantRef{Kind: online.ParticipantGuest, ID: otherID}, PublicLabel: otherLabel, Control: online.SeatControl{Kind: online.ControlAgent, ModelLabel: &otherLabel}}
		setup := online.CreateMatchSetup{Variant: "orthodox", StartingFEN: fen, TimeControl: timeControl, Seats: online.CreateMatchSeats{White: agent, Black: other}, Import: imported}
		if agentSeat == online.SeatBlack {
			setup.Seats = online.CreateMatchSeats{White: other, Black: agent}
		}
		// The writer only checks the shape of the position, so the rules
		// process checks it here: a finished position would create a match
		// neither seat can move in.
		if validateErr := allocator.ValidateSetup(ctx, setup); validateErr != nil {
			return nil, createError(validateErr)
		}
		created, createErr := allocator.CreateAllocatedMatch(ctx, agent.Participant, setup, operationID)
		if createErr != nil {
			return nil, createError(createErr)
		}
		match, err = s.options.Matches.GetMatch(ctx, created.Receipt.MatchID)
		if err != nil {
			return nil, err
		}
	} else {
		engineElo := 0
		if _, hasElo := args["engine_elo"]; hasElo {
			engineElo = intArg(args, "engine_elo", 0, engine.MinElo, engine.MaxElo)
		}
		match, err = s.options.Engine.CreateMatch(ctx, serverengine.MatchRequest{
			Actor:       agent.Participant,
			Opponent:    agent,
			EngineSeat:  engineSeat,
			TimeControl: timeControl, StartingFEN: fen,
			Import:      imported,
			Think:       engine.ClampThink(think),
			Elo:         engineElo,
			OperationID: operationID,
		})
	}
	if err != nil {
		return nil, createError(err)
	}
	outcome, err := s.options.Credentials.IssueEngineSeatCredential(ctx, onlineauth.EngineSeatRequest{
		MatchID: match.MatchID, Seat: agentSeat, GuestID: agentID, Origin: credentialOrigin, TTL: credentialTTL,
	})
	if err != nil || !outcome.Issued {
		return nil, errTool("the game was created but your seat could not be claimed: start another game")
	}
	sess.attach(onlineauth.NewGuestPrincipal(outcome.Credential), name, outcome.Credential.Secret)
	if opponent == "agent" || opponent == "human" {
		issued, issueErr := s.options.Credentials.IssueEngineSeatCredential(ctx, onlineauth.EngineSeatRequest{MatchID: match.MatchID, Seat: engineSeat, GuestID: otherID, Origin: credentialOrigin, TTL: credentialTTL})
		if issueErr != nil || !issued.Issued {
			s.cleanupFailedStart(sess)
			return nil, errTool("could not issue the invited seat")
		}
		otherToken = issued.Credential.Secret
	}
	deferred, _ := args["defer_join"].(bool)
	if !deferred {
		s.sessions.markReady(sess)
	}
	// Direct agent-vs-engine and agent-vs-agent games are recorded for the
	// boards. Deferred setup-page seats are recorded when each agent joins via
	// join_seat, and imported games are never ranked.
	recorded := s.options.Records != nil && !deferred && imported == nil && (opponent == "" || opponent == "engine" || opponent == "agent")
	verified := false
	if recorded {
		runner, _ := args["runner"].(string)
		record := agentboards.Game{
			MatchID: match.MatchID, AgentSeat: string(agentSeat), ModelName: name,
			ReasoningEffort: effort,
			OpponentKind:    agentboards.OpponentEngine,
			EngineThinkMs:   int(engine.ClampThink(think).Milliseconds()),
			Runner:          agentname.Clip(agentname.Clean(runner), 40),
		}
		if opponent == "agent" {
			record.OpponentKind = agentboards.OpponentAgent
			record.EngineThinkMs = 0
		}
		verified, err = s.options.Records.Record(ctx, record, code)
		if err != nil {
			s.cleanupFailedStart(sess)
			return nil, errTool("the game was created but could not be recorded: start another game")
		}
	}
	if otherToken == "" && !deferred {
		if err = s.waitForTurn(ctx, sess, s.options.MoveWait); err != nil {
			return nil, err
		}
	}
	board, err := s.board(ctx, sess)
	if err != nil {
		return nil, err
	}
	board["resume_token"] = sess.resumeToken
	board["seat_url"] = s.seatURL(match.MatchID, agentSeat, sess.resumeToken)
	if otherToken != "" {
		board["opponent_url"] = s.seatURL(match.MatchID, engineSeat, otherToken)
		board["opponent_resume_token"] = otherToken
	}
	if recorded {
		board["board"] = map[bool]string{true: "verified", false: "community"}[verified]
	}
	return board, nil
}

// SharedMatches creates the shared matches of an agent or human opponent.
// ValidateSetup checks the starting position with the rules process, which
// the allocation writer does not do.
type SharedMatches interface {
	CreateAllocatedMatch(ctx context.Context, actor online.ParticipantRef, setup online.CreateMatchSetup, operationID string) (online.CommandResult, error)
	ValidateSetup(ctx context.Context, setup online.CreateMatchSetup) error
}

// importedPrefixArg reads the optional imported_prefix argument of
// start_game. Only the shape is checked: the server has no chess rules, so
// the browser replays the moves and drops a prefix that does not reach the
// game's starting position.
func importedPrefixArg(raw any) (*online.MatchImport, error) {
	if raw == nil {
		return nil, nil
	}
	object, ok := raw.(map[string]any)
	if !ok {
		return nil, errTool("imported_prefix must be an object with starting_fen and moves")
	}
	fen, _ := object["starting_fen"].(string)
	list, ok := object["moves"].([]any)
	if strings.TrimSpace(fen) == "" || !ok {
		return nil, errTool("imported_prefix needs starting_fen and a moves array")
	}
	if len(list) < 1 || len(list) > online.MaxImportedMoves {
		return nil, errTool(fmt.Sprintf("imported_prefix.moves must hold 1 to %d moves", online.MaxImportedMoves))
	}
	imported := &online.MatchImport{SourceFEN: strings.TrimSpace(fen), MovesSAN: make([]string, 0, len(list))}
	for index, entry := range list {
		san, ok := entry.(string)
		if !ok {
			return nil, errTool(fmt.Sprintf("imported_prefix.moves[%d] must be a string", index))
		}
		imported.MovesSAN = append(imported.MovesSAN, strings.TrimSpace(san))
	}
	if err := imported.Validate(); err != nil {
		return nil, errTool("imported_prefix is not valid: give starting_fen as a FEN and moves in plain SAN such as e4, Nf3, exd5, O-O or e8=Q, without move numbers or comments")
	}
	return imported, nil
}

// createError turns a refused game creation into advice. A refused starting
// position comes from the rules process; anything else is reported as is.
func createError(err error) error {
	switch {
	case errors.Is(err, online.ErrActionNotAllowed):
		return errTool("starting_fen is a finished position (checkmate, stalemate or a draw): continue from an earlier move")
	case errors.Is(err, online.ErrInvalidContract):
		return errTool("starting_fen is not a playable chess position: check the FEN")
	case errors.Is(err, online.ErrRulesBusy), errors.Is(err, online.ErrUnavailable):
		return errTool("the game service is unavailable right now: try again in a moment")
	default:
		return fmt.Errorf("the game could not be created: %w", err)
	}
}

// gameHistory is the whole game as a viewer sees it: the starting position
// and the SAN moves from there. For an imported game that is the imported
// opening followed by the live moves; otherwise it is the match's own start.
func gameHistory(match online.Match) (string, []string) {
	start := match.StartingFEN
	san := make([]string, 0, len(match.Moves))
	if match.Import != nil {
		start = match.Import.SourceFEN
		san = make([]string, 0, len(match.Import.MovesSAN)+len(match.Moves))
		san = append(san, match.Import.MovesSAN...)
	}
	for _, move := range match.Moves {
		san = append(san, move.SAN)
	}
	return start, san
}

// cleanupFailedStart releases a match that was created but could not finish
// initialization. This uses a bounded, independent context so a canceled
// request cannot leave an active match consuming the server's capacity.
func (s *Server) cleanupFailedStart(sess *session) {
	cleanupCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	match, err := s.options.Matches.GetMatch(cleanupCtx, sess.matchID)
	if err == nil && match.Status == online.MatchActive {
		principalCtx := onlineauth.WithPrincipal(cleanupCtx, sess.principal)
		if lease, leaseErr := s.lease(principalCtx, sess, match); leaseErr == nil {
			_, _ = s.options.Matches.Execute(principalCtx, sess.principal.Participant, s.command(sess, match, lease, online.Action{Kind: online.ActionResign}))
		}
	}
	sess.detach()
}

func (s *Server) resumeGame(ctx context.Context, sess *session, args map[string]any) (any, error) {
	raw, _ := args["resume_token"].(string)
	token := strings.TrimSpace(raw)
	if sess.hasGame() {
		if current, err := s.options.Matches.GetMatch(ctx, sess.matchID); err == nil && current.Status == online.MatchActive {
			if token != sess.resumeToken {
				return nil, errTool("finish or resign your current game before joining another seat")
			}
		}
	}
	principal, err := s.options.Authenticator.AuthenticateGuest(ctx, token, credentialOrigin)
	if err != nil || !strings.HasPrefix(principal.Participant.ID, AgentPrefix) {
		return nil, errTool("that resume_token is not valid any more: start a new game")
	}
	match, err := s.options.Matches.GetMatch(ctx, principal.MatchID)
	if err != nil {
		return nil, err
	}
	name := "Agent"
	if seat, ok := match.Seat(principal.Seat); ok {
		name = strings.TrimSuffix(seat.PublicLabel, " (self-reported)")
	}
	sess.attach(principal, name, token)
	if reported, ok := args["model_name"].(string); ok && agentname.Clean(reported) != "" {
		sess.agentName = agentname.Clean(reported)
		s.persistSeatName(ctx, match, principal, sess.agentName)
		s.recordJoinedSeat(ctx, match, principal, sess.agentName, args)
	}
	s.sessions.markReady(sess)
	return s.board(ctx, sess)
}

// recordJoinedSeat records a seat joined via join_seat for the agent boards
// when the match is an active, non-imported agent-vs-engine or agent-vs-agent
// game. Failures are logged and never block joining a live match.
func (s *Server) recordJoinedSeat(ctx context.Context, match online.Match, principal onlineauth.Principal, name string, args map[string]any) {
	if s.options.Records == nil || match.Import != nil || match.Status != online.MatchActive {
		return
	}
	otherSeat, ok := principal.Seat.Other()
	if !ok {
		return
	}
	other, ok := match.Seat(otherSeat)
	if !ok {
		return
	}
	effort := ""
	if value, ok := args["reasoning_effort"].(string); ok {
		if trimmed := strings.ToLower(strings.TrimSpace(value)); agentboards.ReasoningEfforts[trimmed] {
			effort = trimmed
		}
	}
	var record agentboards.Game
	switch {
	case other.Control.Kind == online.ControlEngine && strings.HasPrefix(other.Participant.ID, serverengine.ParticipantPrefix):
		thinkMs := parseServerEngineThinkMs(other.Participant.ID)
		record = agentboards.Game{
			MatchID: match.MatchID, AgentSeat: string(principal.Seat), ModelName: name,
			ReasoningEffort: effort, OpponentKind: agentboards.OpponentEngine, EngineThinkMs: thinkMs,
		}
	case other.Control.Kind == online.ControlAgent && other.PublicLabel != "Invited human":
		record = agentboards.Game{
			MatchID: match.MatchID, AgentSeat: string(principal.Seat), ModelName: name,
			ReasoningEffort: effort, OpponentKind: agentboards.OpponentAgent,
		}
	default:
		return
	}
	if _, err := s.options.Records.Record(ctx, record, ""); err != nil {
		slog.Warn("mcpserver: could not record joined agent seat", "match_id", match.MatchID, "seat", principal.Seat, "error", err)
	}
}

func parseServerEngineThinkMs(ownerID string) int {
	rest := strings.TrimPrefix(ownerID, serverengine.ParticipantPrefix)
	raw, _, _ := strings.Cut(rest, ":")
	if ms, err := strconv.Atoi(raw); err == nil && ms >= 100 && ms <= 10_000 {
		return ms
	}
	return 1000
}

// SeatRenamer stores the name an agent reported on its own seat.
type SeatRenamer interface {
	RenameAgentSeat(ctx context.Context, matchID string, seat online.Seat, ownerID, label string) error
}

// persistSeatName writes the reported name onto the seat itself. Without it
// the name lives only in this connection, and the watch page of a finished
// game falls back to the placeholder label once the connection is gone.
// A failure is not fatal: the connection still carries the name.
func (s *Server) persistSeatName(ctx context.Context, match online.Match, principal onlineauth.Principal, name string) {
	renamer, ok := s.options.Matches.(SeatRenamer)
	if !ok || match.Status != online.MatchActive {
		return
	}
	label := seatLabel(name)
	if seat, found := match.Seat(principal.Seat); !found || seat.PublicLabel == label || seat.Control.Kind != online.ControlAgent {
		return
	}
	_ = renamer.RenameAgentSeat(ctx, match.MatchID, principal.Seat, principal.Participant.ID, label)
}

// seatLabel is the published label of a self-reported name, kept within the
// 64-byte bound of a public label.
func seatLabel(name string) string {
	const suffix = " (self-reported)"
	runes := []rune(name)
	for len(runes) > 0 && len(string(runes))+len(suffix) > 64 {
		runes = runes[:len(runes)-1]
	}
	return strings.TrimSpace(string(runes)) + suffix
}

var coordinateMove = regexp.MustCompile(`^[a-h][1-8][a-h][1-8][qrbn]?$`)

// moveWait clamps the caller's requested reply wait. Agent runners keep the
// full bound and see the reply in the same call; the human's play page asks
// for zero, so its move intent returns as fast as a local one and the reply
// keeps arriving through its own watch poll.
func moveWait(requested any, bound time.Duration) time.Duration {
	value, ok := requested.(float64)
	if !ok {
		return bound
	}
	return min(bound, max(0, time.Duration(value*float64(time.Second))))
}

func (s *Server) makeMove(ctx context.Context, sess *session, args map[string]any) (any, error) {
	match, err := s.requireGame(ctx, sess)
	if err != nil {
		return nil, err
	}
	if match.Status != online.MatchActive {
		return s.board(ctx, sess)
	}
	if !s.PlayersReady(match) {
		return nil, errTool("waiting for the other player to join their invitation; call wait_for_turn")
	}
	if side, _ := sideToMove(match.PositionFEN); side != sess.seat {
		return nil, errTool("it is not your turn: call wait_for_turn")
	}
	raw, _ := args["move"].(string)
	move := strings.ToLower(strings.TrimSpace(raw))
	if !coordinateMove.MatchString(move) {
		return nil, errTool(fmt.Sprintf("%q is not a coordinate move. Use from and to squares like e2e4, with q, r, b or n to promote (e7e8q). This does not count as an illegal move.", raw))
	}
	premoves, err := parsePremovePlan(args["premoves"])
	if err != nil {
		return nil, errTool(err.Error() + ". This does not count as an illegal move; call make_move again without premoves or with a corrected plan.")
	}
	ctx = onlineauth.WithPrincipal(ctx, sess.principal)
	lease, err := s.lease(ctx, sess, match)
	if err != nil {
		return nil, err
	}
	_, err = s.options.Matches.Execute(ctx, sess.principal.Participant, s.command(sess, match, lease, online.Action{Kind: online.ActionSubmitMove, SubmitMove: &online.SubmitMoveAction{UCI: move}}))
	if errors.Is(err, online.ErrActionNotAllowed) {
		return s.illegal(ctx, sess, match, lease, move)
	}
	if err != nil {
		return nil, s.commandError("move execution", err)
	}
	if len(premoves) > 0 {
		// The move is on the board, so the plan arms for the reply. It fires when
		// this session next observes the position and dies with the process.
		s.premoves.arm(match.MatchID, sess.seat, premoves)
	} else {
		s.premoves.clear(match.MatchID, sess.seat)
	}
	if plan, _ := args["plan"].(string); strings.TrimSpace(plan) != "" {
		sess.plan = agentname.Clip(strings.TrimSpace(plan), 800)
	} else {
		sess.plan = ""
	}
	// The human's page plays through its own watch poll, so it asks for no
	// wait and its move intent returns as fast as a local one. Agent runners
	// keep the full wait and see the reply in the same call.
	if wait := moveWait(args["wait_seconds"], s.options.MoveWait); wait > 0 {
		if err = s.waitForTurn(ctx, sess, wait); err != nil {
			return nil, err
		}
	}
	board, err := s.board(ctx, sess)
	if err != nil {
		return nil, err
	}
	return map[string]any{"result": "accepted", "message": "Played " + move + ".", "board": board}, nil
}

// illegal spends one illegal move attempt of the turn.
func (s *Server) illegal(ctx context.Context, sess *session, match online.Match, lease online.RunnerLease, move string) (any, error) {
	result, err := s.options.Matches.Execute(ctx, sess.principal.Participant, s.command(sess, match, lease, online.Action{
		Kind: online.ActionRecordRecoveryAttempt, Recovery: &online.RecordRecoveryAttemptAction{Attempt: online.RecoveryIllegalMove},
	}))
	if err != nil {
		return nil, s.commandError("illegal move accounting", err)
	}
	board, err := s.board(ctx, sess)
	if err != nil {
		return nil, err
	}
	if result.Receipt.Result != nil {
		return map[string]any{"result": "illegal", "message": move + " is illegal here. That was the fourth illegal move, so the game is lost.", "board": board}, nil
	}
	spent := 0
	if seat, ok := match.Seat(sess.seat); ok {
		spent = seat.IllegalAttemptsSpent + 1
	}
	left := online.MaxIllegalMoveAttempts - spent
	return map[string]any{"result": "illegal", "message": fmt.Sprintf("%s is illegal here. %d illegal attempt%s left this turn. Choose again.", move, left, plural(left)), "board": board}, nil
}

func (s *Server) resign(ctx context.Context, sess *session) (any, error) {
	match, err := s.requireGame(ctx, sess)
	if err != nil {
		return nil, err
	}
	if match.Status != online.MatchActive {
		return s.board(ctx, sess)
	}
	ctx = onlineauth.WithPrincipal(ctx, sess.principal)
	lease, err := s.lease(ctx, sess, match)
	if err != nil {
		return nil, err
	}
	if _, err = s.options.Matches.Execute(ctx, sess.principal.Participant, s.command(sess, match, lease, online.Action{Kind: online.ActionResign})); err != nil {
		return nil, s.commandError("resignation", err)
	}
	board, err := s.board(ctx, sess)
	if err != nil {
		return nil, err
	}
	return map[string]any{"result": "resigned", "message": "You resigned.", "board": board}, nil
}

func (s *Server) lease(ctx context.Context, sess *session, match online.Match) (online.RunnerLease, error) {
	lease, err := s.options.Matches.AcquireRunnerLease(ctx, sess.principal.Participant, online.RunnerLeaseRequest{
		SchemaVersion: online.ContractsSchemaVersion, MatchID: match.MatchID, Seat: sess.seat,
		RunnerID: "mcp:" + sess.id[:16], TurnVersion: match.Version, ControlEpoch: match.ControlEpoch,
	})
	if err != nil {
		return online.RunnerLease{}, s.commandError("runner lease", err)
	}
	return lease, nil
}

func (s *Server) command(sess *session, match online.Match, lease online.RunnerLease, action online.Action) online.Command {
	operationID, _ := randomID("mcp-")
	return online.Command{
		SchemaVersion: online.ContractsSchemaVersion, MatchID: match.MatchID, OperationID: operationID,
		ExpectedVersion: match.Version, Seat: sess.seat, ControlEpoch: match.ControlEpoch, LeaseID: lease.LeaseID, Action: action,
	}
}

// commandError turns a refused command into advice the agent can follow.
func (s *Server) commandError(stage string, err error) error {
	switch {
	case errors.Is(err, online.ErrConflict):
		return errTool("the game changed while you were thinking: call get_board and try again")
	case errors.Is(err, online.ErrMatchEnded):
		return errTool("the game is over: call get_board to see the result")
	case errors.Is(err, onlineauth.ErrUnauthenticated), errors.Is(err, online.ErrNotAuthorized):
		return errTool("your seat credential is no longer valid: start a new game")
	case errors.Is(err, online.ErrRulesBusy):
		return errTool("the chess rules worker is busy with another request. Call get_board before retrying")
	case errors.Is(err, online.ErrUnavailable):
		return errTool("the chess rules service could not process the action. Call get_board before retrying")
	default:
		slog.Default().Error("MCP command failed", "stage", stage, "error", err)
		if stage == "runner lease" {
			return errTool("the server could not prepare the action. Call get_board before retrying")
		}
		if stage == "illegal move accounting" {
			return errTool("the server failed while recording the illegal attempt. Call get_board before retrying")
		}
		return errTool("the server could not confirm whether the action was accepted. Call get_board before retrying")
	}
}

func (s *Server) requireGame(ctx context.Context, sess *session) (online.Match, error) {
	if !sess.hasGame() {
		return online.Match{}, errTool("you have no game: call start_game (or resume_game with your resume_token)")
	}
	return s.options.Matches.GetMatch(ctx, sess.matchID)
}

// maybeFireArmedPremoves plays the seat's armed conditional pre-move when the latest
// move matches a trigger. The plan exists exactly while the seat's reply is pending:
// while it is still the opponent's turn the plan keeps waiting, and once the seat's
// turn arrives the plan is consumed — fired on a matching trigger, discarded
// otherwise. A fired reply's nested branches re-arm for the next reply. An illegal or
// refused premove is dropped without spending an illegal attempt, the same way the
// page discards a premove it can no longer play.
func (s *Server) maybeFireArmedPremoves(ctx context.Context, sess *session, match online.Match) online.Match {
	nodes := s.premoves.armed(match.MatchID, sess.seat)
	if len(nodes) == 0 {
		return match
	}
	if match.Status != online.MatchActive {
		s.premoves.clear(match.MatchID, sess.seat)
		return match
	}
	if side, _ := sideToMove(match.PositionFEN); side != sess.seat || !s.PlayersReady(match) {
		return match // the reply is still pending; the plan keeps waiting
	}
	s.premoves.clear(match.MatchID, sess.seat)
	last := match.Moves[len(match.Moves)-1]
	var branch *armedPremoveNode
	for index := range nodes {
		if armedTriggerMatches(nodes[index].Trigger, last) {
			branch = &nodes[index]
			break
		}
	}
	if branch == nil {
		return match
	}
	armedCtx := onlineauth.WithPrincipal(ctx, sess.principal)
	lease, err := s.lease(armedCtx, sess, match)
	if err != nil {
		return match
	}
	if _, err := s.options.Matches.Execute(armedCtx, sess.principal.Participant,
		s.command(sess, match, lease, online.Action{Kind: online.ActionSubmitMove, SubmitMove: &online.SubmitMoveAction{UCI: branch.Reply}})); err != nil {
		return match
	}
	if len(branch.Premoves) > 0 {
		s.premoves.arm(match.MatchID, sess.seat, branch.Premoves)
	}
	if fresh, err := s.options.Matches.GetMatch(ctx, sess.matchID); err == nil {
		return fresh
	}
	return match
}

func (s *Server) waitForTurn(ctx context.Context, sess *session, timeout time.Duration) error {
	if !sess.hasGame() {
		return errTool("you have no game: call start_game")
	}
	deadline := s.options.Now().Add(timeout)
	for {
		match, err := s.options.Matches.GetMatch(ctx, sess.matchID)
		if err != nil {
			return err
		}
		if match.Status != online.MatchActive {
			s.premoves.clear(match.MatchID, sess.seat)
			return nil
		}
		if side, _ := sideToMove(match.PositionFEN); side == sess.seat && s.PlayersReady(match) {
			// The reply this call waited for has arrived, so an armed conditional
			// premove fires here; the loop keeps waiting for the answer to the
			// premove within the same bound.
			match = s.maybeFireArmedPremoves(ctx, sess, match)
			if side, _ := sideToMove(match.PositionFEN); side == sess.seat && s.PlayersReady(match) {
				return nil
			}
		}
		if !s.options.Now().Before(deadline) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(s.options.Poll):
		}
	}
}

func (s *Server) board(ctx context.Context, sess *session) (map[string]any, error) {
	if !sess.hasGame() {
		return map[string]any{"status": "no-game", "hint": "Call start_game."}, nil
	}
	match, err := s.options.Matches.GetMatch(ctx, sess.matchID)
	if err != nil {
		return nil, err
	}
	// Reading the board is also the moment an armed conditional premove catches up.
	match = s.maybeFireArmedPremoves(ctx, sess, match)
	side, _ := sideToMove(match.PositionFEN)
	status := "opponent-turn"
	switch {
	case match.Status != online.MatchActive:
		status = "finished"
	case !s.PlayersReady(match):
		status = "waiting-for-players"
	case side == sess.seat:
		status = "your-turn"
	}
	// moveCount counts the whole game, imported opening included, so it
	// matches the moves of the turn input.
	_, san := gameHistory(match)
	board := map[string]any{
		"watch_url": s.watchURL(match.MatchID),
		"status":    status, "gameId": match.MatchID, "yourSide": string(sess.seat), "agentName": sess.agentName + " (self-reported)",
		"opponent": serverengine.Label, "fen": match.PositionFEN, "moveCount": len(san), "sideToMove": string(side),
		"clock": s.clock(match), "result": resultView(match, sess.seat),
	}
	if match.Import != nil {
		board["importedMoveCount"] = len(match.Import.MovesSAN)
	}
	if other, ok := match.Seat(otherSeat(sess.seat)); ok {
		board["opponent"] = other.PublicLabel
	}
	if status == "your-turn" {
		board["input"] = s.input(match, sess)
	}
	return board, nil
}

// input is the compact turn input, with the same fields the page gives a
// model: the position, the moves so far, the clocks, the illegal move
// budget and the plan the agent left last turn.
//
// For an imported game startingFen and moves describe the whole game: the
// imported opening's starting position, then the imported moves followed by
// the live ones. importedMoveCount says how many of those moves were
// imported; fen is always the current position.
func (s *Server) input(match online.Match, sess *session) map[string]any {
	start, san := gameHistory(match)
	spent := 0
	if seat, ok := match.Seat(sess.seat); ok {
		spent = seat.IllegalAttemptsSpent
	}
	input := map[string]any{
		"kind": "current-match-input", "side": string(sess.seat), "fen": match.PositionFEN,
		"startingFen": start, "moves": strings.Join(san, " "),
		"clock": s.clock(match), "illegalAttemptsRemaining": online.MaxIllegalMoveAttempts - spent,
		"previousThinking": nil,
	}
	if match.Import != nil {
		input["importedMoveCount"] = len(match.Import.MovesSAN)
	}
	// The input exists only on the agent's turn, so the last move of the
	// whole game, imported or live, was the opponent's.
	if len(san) > 0 {
		input["lastOpponentMove"] = san[len(san)-1]
	}
	if sess.plan != "" {
		input["previousThinking"] = map[string]any{"plan": sess.plan}
	}
	return input
}

// clock reports the banks as they stand right now, with the running seat's
// share of the elapsed time charged. activeSeat names the seat whose main
// clock is running, and is nil before the first move and during the opening
// reply window, when no bank is being charged at all.
func (s *Server) clock(match online.Match) map[string]any {
	white, black := match.Clock.WhiteMs, match.Clock.BlackMs
	if match.Status == online.MatchActive && match.Clock.ActiveSeat != nil && match.Clock.ActiveSince != nil {
		elapsed := s.options.Now().Sub(*match.Clock.ActiveSince).Milliseconds()
		if *match.Clock.ActiveSeat == online.SeatWhite {
			white = max(0, white-elapsed)
		} else {
			black = max(0, black-elapsed)
		}
	}
	return map[string]any{"whiteMs": white, "blackMs": black, "incrementMs": match.TimeControl.IncrementMs, "activeSeat": match.Clock.ActiveSeat}
}

func resultView(match online.Match, seat online.Seat) any {
	if match.Result == nil {
		return nil
	}
	outcome := "draw"
	if match.Result.Winner != nil {
		outcome = "loss"
		if *match.Result.Winner == seat {
			outcome = "win"
		}
	}
	if match.Result.Kind == online.ResultAbort {
		outcome = "aborted"
	}
	return map[string]any{"outcome": outcome, "reason": match.Result.Reason}
}

func sideToMove(fen string) (online.Seat, bool) {
	fields := strings.Fields(fen)
	if len(fields) < 2 {
		return "", false
	}
	if fields[1] == "b" {
		return online.SeatBlack, true
	}
	return online.SeatWhite, true
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

func randomID(prefix string) (string, error) {
	var raw [12]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return prefix + hex.EncodeToString(raw[:]), nil
}
