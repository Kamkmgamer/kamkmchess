package online

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// insertMatchImport stores the imported opening of a new match. It runs in
// the transaction that creates the match, so a match never exists without the
// opening it was created with. A setup without an import writes nothing.
func insertMatchImport(ctx context.Context, tx pgx.Tx, matchID string, imported *MatchImport) error {
	if imported == nil {
		return nil
	}
	if err := imported.Validate(); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO online_match_imports(match_id,source_fen,moves_san) VALUES($1,$2,$3)`,
		matchID, imported.SourceFEN, imported.MovesSAN)
	return err
}

// loadMatchImport reads the imported opening of a match. A match that did not
// continue an imported game has none.
func loadMatchImport(ctx context.Context, q queryer, matchID string) (*MatchImport, error) {
	var imported MatchImport
	err := q.QueryRow(ctx, `SELECT source_fen,moves_san FROM online_match_imports WHERE match_id=$1`, matchID).Scan(&imported.SourceFEN, &imported.MovesSAN)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &imported, nil
}
