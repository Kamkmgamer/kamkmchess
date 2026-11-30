-- Schema version 30. The imported opening of a match. Additive only.
--
-- A person can import a game (a PGN or a game link), pick a ply, and continue
-- from there. The match itself still starts from the position at that ply:
-- online_matches.starting_fen is that position, and match play, clocks,
-- readiness and takebacks never look at this table.
--
-- online_match_imports keeps the moves that led to the starting position, so a
-- viewer, a replay or an agent can show the whole game. source_fen is the
-- position the imported moves start from, and moves_san are those moves in
-- SAN, in order. The server has no chess rules, so it stores the shape only;
-- the browser replays the moves and drops a prefix that does not reach the
-- match's starting position.
--
-- The row is written in the transaction that creates the match and is never
-- rewritten or deleted, like the accepted moves. It holds moves and a
-- position, never a person, a credential or a provider request.
CREATE TABLE IF NOT EXISTS online_match_imports (
  match_id text PRIMARY KEY REFERENCES online_matches(match_id) ON DELETE CASCADE,
  source_fen text NOT NULL CHECK (length(source_fen) BETWEEN 4 AND 128 AND source_fen !~ '[[:cntrl:]]'),
  -- Every entry is one strict SAN move. The joined form is checked because a
  -- CHECK cannot loop over the array; a NULL entry is refused separately,
  -- since array_to_string would skip it.
  moves_san text[] NOT NULL CHECK (
    cardinality(moves_san) BETWEEN 1 AND 600
    AND array_ndims(moves_san) = 1
    AND array_position(moves_san, NULL) IS NULL
    AND array_to_string(moves_san, ' ') ~ '^(O-O(-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](x[a-h])?[1-8](=[QRBN])?)[+#]?( (O-O(-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](x[a-h])?[1-8](=[QRBN])?)[+#]?)*$'
  ),
  created_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS online_match_imports_immutable ON online_match_imports;
CREATE TRIGGER online_match_imports_immutable BEFORE UPDATE OR DELETE ON online_match_imports
FOR EACH ROW EXECUTE FUNCTION online_reject_mutation();

-- Runtime grants follow the KHA-65 pattern. The API role reads and appends the
-- imports, the private rules process keeps no table privileges at all.
DO $$
DECLARE
  schema_name text := current_schema();
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kamkm_online_api') THEN
    EXECUTE format('GRANT SELECT, INSERT ON TABLE %I.online_match_imports TO kamkm_online_api', schema_name);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kamkm_online_rules') THEN
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.online_match_imports FROM kamkm_online_rules', schema_name);
  END IF;
END
$$;

-- New shared tables never fall back to PUBLIC access.
REVOKE ALL PRIVILEGES ON TABLE online_match_imports FROM PUBLIC;
