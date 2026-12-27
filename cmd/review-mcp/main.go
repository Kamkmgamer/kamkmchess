// Command review-mcp runs a lightweight, zero-database collaborative chess
// game review MCP server locally (default http://127.0.0.1:8787/v1/mcp).
package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/Kamkmgamer/kamkmchess/backend/mcpserver"
)

func main() {
	addr := strings.TrimSpace(os.Getenv("REVIEW_MCP_ADDR"))
	if addr == "" {
		addr = "127.0.0.1:8787"
	}
	origins := []string{
		"http://localhost:5173",
		"http://127.0.0.1:5173",
		"http://localhost:5175",
		"http://127.0.0.1:5175",
		"http://localhost:4173",
		"http://127.0.0.1:4173",
	}
	if extra := strings.TrimSpace(os.Getenv("REVIEW_MCP_ALLOWED_ORIGINS")); extra != "" {
		for _, item := range strings.Split(extra, ",") {
			if trimmed := strings.TrimSpace(item); trimmed != "" {
				origins = append(origins, trimmed)
			}
		}
	}

	endpoint := mcpserver.NewReviewOnly(mcpserver.ReviewServerOptions{
		PageOrigin:     "http://127.0.0.1:5173",
		AllowedOrigins: origins,
	})
	mux := http.NewServeMux()
	mux.Handle("/v1/mcp", endpoint)
	mux.Handle("/v1/mcp/reviews", endpoint)
	mux.Handle("/v1/mcp/reviews/", endpoint)

	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	slog.Info("kamkm chess live review MCP server listening", "mcp_url", "http://"+addr+"/v1/mcp")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()

	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		slog.Error("review-mcp failed", "error", err)
		os.Exit(1)
	}
}
