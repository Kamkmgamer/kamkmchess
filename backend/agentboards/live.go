package agentboards

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// LiveGame describes one currently active public MCP agent match for spectators.
type LiveGame struct {
	MatchID   string    `json:"matchId"`
	White     string    `json:"white"`
	Black     string    `json:"black"`
	MoveCount int       `json:"moveCount"`
	FEN       string    `json:"fen"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// LiveGamesResponse is served by GET /v1/public/live-games.
type LiveGamesResponse struct {
	Games     []LiveGame `json:"games"`
	UpdatedAt time.Time  `json:"updatedAt"`
}

// LiveReader lists active public agent matches.
type LiveReader interface {
	ListLiveGames(ctx context.Context, limit int) ([]LiveGame, error)
}

// ListLiveGames returns active hosted MCP matches that have started or had
// recent activity so spectators can click in and watch live.
func (s *Store) ListLiveGames(ctx context.Context, limit int) ([]LiveGame, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	rows, err := s.db.Query(ctx, `SELECT m.match_id,
			COALESCE(NULLIF(trim(sw.public_label), ''), sw.model_label, 'White') AS white_name,
			COALESCE(NULLIF(trim(sb.public_label), ''), sb.model_label, 'Black') AS black_name,
			(SELECT count(*) FROM online_moves mv WHERE mv.match_id = m.match_id) AS move_count,
			m.position_fen,
			m.updated_at
		FROM online_matches m
		JOIN online_seats sw ON sw.match_id = m.match_id AND sw.seat = 'white'
		JOIN online_seats sb ON sb.match_id = m.match_id AND sb.seat = 'black'
		JOIN online_clocks c ON c.match_id = m.match_id
		WHERE m.status = 'active'
		  AND ((sw.owner_kind = 'guest' AND sw.owner_id LIKE 'mcp-agent:%')
		    OR (sb.owner_kind = 'guest' AND sb.owner_id LIKE 'mcp-agent:%'))
		  AND (c.white_moved OR c.black_moved OR c.active_seat IS NOT NULL)
		  AND m.updated_at > clock_timestamp() - interval '2 hours'
		ORDER BY m.updated_at DESC, m.match_id
		LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	games := []LiveGame{}
	for rows.Next() {
		var g LiveGame
		if err = rows.Scan(&g.MatchID, &g.White, &g.Black, &g.MoveCount, &g.FEN, &g.UpdatedAt); err != nil {
			return nil, err
		}
		games = append(games, g)
	}
	return games, rows.Err()
}

// LiveGamesHandler serves GET /v1/public/live-games with short-lived caching.
func LiveGamesHandler(reader LiveReader, ttl time.Duration) http.Handler {
	var (
		mu       sync.Mutex
		cached   LiveGamesResponse
		cachedAt time.Time
	)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		mu.Lock()
		fresh := !cachedAt.IsZero() && time.Since(cachedAt) <= ttl
		resp := cached
		mu.Unlock()
		if !fresh {
			games, err := reader.ListLiveGames(r.Context(), 20)
			if err != nil {
				http.Error(w, "live games unavailable", http.StatusServiceUnavailable)
				return
			}
			resp = LiveGamesResponse{Games: games, UpdatedAt: time.Now().UTC()}
			mu.Lock()
			cached = resp
			cachedAt = time.Now()
			mu.Unlock()
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=5")
		_ = json.NewEncoder(w).Encode(resp)
	})
}
