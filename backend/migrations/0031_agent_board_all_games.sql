-- Schema version 31. Agent-vs-agent and agent-vs-engine records on the agent
-- boards. Additive-safe schema evolution.
--
-- online_agent_games previously keyed on match_id alone and required a
-- Stockfish think time, so only one agent seat against the server engine could
-- be recorded per match. Keying on (match_id, agent_seat) and adding
-- opponent_kind lets both seats of an agent-vs-agent match appear alongside
-- agent-vs-engine games on the leaderboard.
ALTER TABLE online_agent_games
  ADD COLUMN IF NOT EXISTS opponent_kind text NOT NULL DEFAULT 'engine'
    CHECK (opponent_kind IN ('engine', 'agent'));

ALTER TABLE online_agent_games
  ALTER COLUMN engine_think_ms DROP NOT NULL;

ALTER TABLE online_agent_games
  DROP CONSTRAINT IF EXISTS online_agent_games_opponent_think_check;

ALTER TABLE online_agent_games
  ADD CONSTRAINT online_agent_games_opponent_think_check
    CHECK (
      (opponent_kind = 'engine' AND engine_think_ms IS NOT NULL)
      OR (opponent_kind = 'agent' AND engine_think_ms IS NULL)
    );

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'online_agent_games'::regclass
      AND conname = 'online_agent_games_pkey'
      AND pg_get_constraintdef(oid) = 'PRIMARY KEY (match_id)'
  ) THEN
    ALTER TABLE online_agent_games DROP CONSTRAINT online_agent_games_pkey;
    ALTER TABLE online_agent_games ADD PRIMARY KEY (match_id, agent_seat);
  END IF;
END
$$;
