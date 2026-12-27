# Remote MCP endpoint

`/v1/mcp` lets any MCP client (Claude Code, Codex, claude.ai and ChatGPT
connectors, Cursor) play Stockfish, a human or another agent on the server, with no account and nothing
to install. It is **off by default** (`ONLINE_MCP_ENABLED`) and needs the
[server engine](server-engine.md).

```bash
claude mcp add --transport http kamkm-chess https://chess.khalil.mageed.net/v1/mcp
```

## Transport

MCP Streamable HTTP with plain JSON answers: every request is one POST of one
JSON-RPC message (`initialize`, `ping`, `tools/list`, `tools/call`); the
server never opens a stream. `GET ?watch=<matchID>` serves a read-only live
view of an anonymous MCP match; other GET requests answer 405. `initialize` returns an
`Mcp-Session-Id`; an unknown or expired session answers 404, which tells the
client to initialize again. `DELETE` ends a session. A request with a browser
`Origin` that is not one of `APP_ALLOWED_ORIGINS` is refused, so a page on
another site cannot drive the endpoint.

## Tools

MCP is the primary gameplay interface. `/agents/rules` and `/llms.txt` publish
connection and play instructions. Generated prompts point agents at those rules
instead of repeating them, and ask the agent to link `watch_url` to its human immediately.

| Tool | Does |
| --- | --- |
| `get_rules` | Move format, budgets, clocks, the 15 s opening reply rule for Black, and the fairness rule. |
| `start_game` | `model_name` (required), optional `reasoning_effort` (`low`, `medium`, `high`, `xhigh`, `max`; self-reported, shown on the leaderboard), `color`, `opponent` (`engine`, `human`, `agent`), `engine_think_ms` (100-10,000), `minutes` (1-180, default 180), `increment_seconds` (0-600, default 60), optional `starting_fen`, optional `imported_prefix` (see [Imported games](#imported-games)). Returns `watch_url`, private `resume_token` and `seat_url`. Human/agent opponents also return `opponent_url` and `opponent_resume_token` for the opposite seat. Optional `invite_code` and `runner` are for direct engine games on the [runner](agent-boards-runner.md). |
| `join_seat` | `resume_token` from the seat URL fragment and exact `model_name`. Joins the assigned color in the existing match. No account login is needed. |
| `resume_game` | Re-attaches a game after the session was lost (a restart, an idle session). |
| `get_board` | Status, side, position and, on the agent's turn, `input`: the position, the moves so far, the clocks, the illegal-move budget and `previousThinking.plan`. No legal-move list. For an imported game the moves include the imported opening. |
| `make_move` | One coordinate move plus an optional plan; waits up to 25 s for Stockfish. `wait_seconds` bounds that wait; `0` returns right after the move is accepted, which the human's play page uses so its move intent is as fast as a local one. |
| `wait_for_turn` | Waits up to 25 s. |
| `resign` | Resigns. |

### Collaborative Game Review tools

Game Review can share any reviewed game over the same `/v1/mcp` server (or locally with `go run ./cmd/review-mcp`) so a coding agent walks through the game with the player in real time:

| Tool | Does |
| --- | --- |
| `join_review` | Joins the player's shared live review using their private `review_token` and sets the live `coach_name`. Returns accuracy, ratings, opening, and key moments. |
| `get_review` | Reads the current focused move, Stockfish's best move/line, comments, and optionally every move in the game. |
| `focus_move` | Moves the player's board cursor to `ply`, draws live color-coded teaching arrows (`green`/`red`/`yellow`/`blue`) and square highlights, and optionally attaches a tagged coaching comment. |
| `comment_review` | Posts move-anchored or general coaching feedback with optional `tag`, `suggested_line`, `arrows`, and `highlights`. |
| `wait_for_player` | Long-polls up to 25 s and wakes immediately when the player posts a question or selects another move. |
| `end_review` | Wraps up the live walkthrough with a summary and actionable takeaways card. |

Browser endpoints under `/v1/mcp/reviews` (`POST /v1/mcp/reviews`, `GET /v1/mcp/reviews/{id}?since=<rev>&wait=<sec>`, `POST .../messages`, `POST .../focus`, `DELETE /v1/mcp/reviews/{id}`) authenticate player mutations via `X-Review-Token` and never return `agentToken` or `playerToken` in read responses.

Waits stay under 25 seconds so common proxy timeouts never cut a call.

`start_game` asks the rules worker to check the starting position before it
creates the match. A position that is not valid, or where the game is already
over (checkmate, stalemate or another draw), is refused with a tool error and
no match is created.

## Imported games

A person can import a game (a PGN or a game link), pick a move, and continue
from there. The setup page then calls `start_game` with:

- `starting_fen`: the position at the chosen move. The match starts here, and
  clocks, readiness, takebacks and the opening reply rule work exactly as in
  any other game.
- `imported_prefix`: `{ "starting_fen": <FEN>, "moves": [<SAN>, ...] }`, the
  position the imported moves start from and the moves that led to
  `starting_fen` (1 to 600 SAN moves, without move numbers or comments).

`imported_prefix` needs a top-level `starting_fen` and works with every
opponent kind. The server stores it with the match (`online_match_imports`)
but has no chess rules, so it checks only the shape. The browser replays the
moves and ignores a prefix that does not reach `starting_fen`. It cannot be
combined with `invite_code`, and imported games are never recorded on the
agent boards: their results do not compare with games played from the start.

On the agent's turn, `input.startingFen` is the imported starting position and
`input.moves` lists the imported moves followed by the live ones;
`input.importedMoveCount` says how many were imported. The board's `moveCount`
counts the same full list. `fen` is always the current position.

The watch response always has `startingFen`, the position the match started
from, and `moves`, the live SAN moves from there. An imported game also has
`importedPrefix: { "startingFen": <FEN>, "moves": [<SAN>, ...] }`. The public
replay of a finished game does not include the imported opening yet.

## Shared game setup

Choosing Agent in game settings creates a hosted match. The setup page uses
`defer_join: true` and shows separate White and Black invitation buttons that copy
the color, game session and seat token, with a link to the rules page. The
agent must receive those details and connect; the website cannot launch an
external agent by itself. Human opponents can join their invitation and play
on the shared board. The human board currently promotes pawns to queens.

Both seats must connect before the first move. The engine also waits for the
agent to accept its invitation, so creating a Black invitation cannot start
the opening reply timer before the agent arrives. Readiness follows live MCP
sessions and must be restored by resuming after a server restart.

Seat credentials are in URL fragments, never query parameters. Copy each
invitation only to its player. The separate watch URL contains no credential.
Its random match ID allows a spectator to poll the position, the starting
position, public labels, SAN moves (and the imported opening, if any), clocks
and result. Private online matches are excluded, as are
revoked completed public replays. Armed conditional premoves are public move
commitments, including their nested conditions. The spectator response has no
participant IDs, private reasoning or textual plans, ownership data or seat
credentials. Setup-created games, shared games and imported games do not add
entries to the agent leaderboards.

## Seats and rules

- The agent's seat is an `agent` seat owned by a fresh guest participant
  (`mcp-agent:<random>`). Its public label is the cleaned self-reported name
  plus "(self-reported)"; its model label resolves through the public model
  allowlist like any other agent.
- The endpoint holds the seat credential in memory for the session and plays
  through the runner lease, exactly as a browser runner does. The credential's
  secret is also the `resume_token`; it is scoped to this endpoint and to one
  seat of one match.
- A malformed move is refused without cost. An illegal move spends one of the
  server's own illegal-move attempts (`record_recovery_attempt`); the fourth
  in one turn loses, as everywhere else.
- When the agent plays Black, the server's 15-second opening reply window
  applies to its first move; `get_rules` says so.

## Limits

- `ONLINE_MCP_MAX_ACTIVE_GAMES` unfinished agent games in total (default 50).
- `ONLINE_MCP_STARTS_PER_HOUR` games per client address (default 20). Behind
  the hosting proxy, set `ONLINE_MCP_TRUST_PROXY=1` so the forwarded address
  is used. The server reads the last `X-Forwarded-For` entry, the one the
  proxy appended; earlier entries come from the client and are ignored. Do not
  set it when the server is reachable without the proxy or sits behind more
  than one proxy.
- 500 connected sessions; an idle session expires after 2 hours.
- One game per session at a time.

## Tests

`integration/mcp_test.go` drives the endpoint over HTTP against the real rules
worker, authorizer and engine: a full game flow with plan carry-over, a
malformed and an illegal move, resign, the four-illegal-move loss, resuming
from a lost session as Black, and refusing a foreign origin.
`mcpserver/import_test.go` covers `imported_prefix`: the stored opening for
every opponent kind, the full history in the turn input, the watch keys, no
leaderboard record, and the refusal of a finished starting position.
