-- Migration 204 : the stored move log of a won Minesweeper game is kept packed (owner, 2026-12-09: "migre les
-- coups deja en db lors du prochain deploiement").
--
-- docs/wiki/frontend/modules/minesweeper.md, "The log on the wire". A win's log was stored as jsonb (about 42
-- bytes a move). The submit now carries it packed (`movePacking.ts`: two bytes of type and cell, a zigzag varint
-- of the gap in ms, base64url), and the replay is stored the same way: `"packedMoves"`. This migration packs
-- every log already stored, with the SAME encoding as the TypeScript codec (a spec pins the two on one log).
--
-- ADDITIVE and plain (not held): one nullable column, `moves` becomes nullable (a new row carries only the packed
-- form) and is NOT cleared - every existing log is kept as it was, so an older image still reads its replays.
-- Dropping the jsonb column is a later, destructive migration, once this one has served. Idempotent for CD: only
-- rows with no packed log yet are packed.
--
-- ROLLBACK. An older image reads `moves`, which is untouched for every row written before this one:
--   ALTER TABLE minesweeper_replays DROP COLUMN IF EXISTS "packedMoves";
-- (a row written after it holds NO jsonb log and would lose its replay: unpack it first or accept the loss).

SET lock_timeout = '5s';

ALTER TABLE minesweeper_replays ADD COLUMN IF NOT EXISTS "packedMoves" text NULL;
ALTER TABLE minesweeper_replays ALTER COLUMN moves DROP NOT NULL;

-- The encoder, session-local: nothing is left in the schema.
CREATE OR REPLACE FUNCTION pg_temp.pack_moves(log jsonb) RETURNS text AS $$
DECLARE
  bytes bytea := ''::bytea;
  prev bigint := 0;
  m jsonb;
  word int;
  t bigint;
  zig bigint;
BEGIN
  FOR m IN SELECT value FROM jsonb_array_elements(log) LOOP
    word := (CASE WHEN m->>'type' = 'flag' THEN 4096 ELSE 0 END) | (((m->>'x')::int) << 6) | ((m->>'y')::int);
    bytes := bytes || set_byte(set_byte('\x0000'::bytea, 0, word >> 8), 1, word & 255);
    t := (m->>'t')::bigint;
    zig := CASE WHEN t - prev >= 0 THEN (t - prev) * 2 ELSE (prev - t) * 2 - 1 END;
    prev := t;
    WHILE zig >= 128 LOOP
      bytes := bytes || set_byte('\x00'::bytea, 0, (zig % 128)::int + 128);
      zig := zig / 128;
    END LOOP;
    bytes := bytes || set_byte('\x00'::bytea, 0, zig::int);
  END LOOP;
  RETURN translate(rtrim(replace(encode(bytes, 'base64'), E'\n', ''), '='), '+/', '-_');
END
$$ LANGUAGE plpgsql IMMUTABLE;

UPDATE minesweeper_replays
SET "packedMoves" = pg_temp.pack_moves(moves)
WHERE "packedMoves" IS NULL
  AND moves IS NOT NULL
  AND jsonb_typeof(moves) = 'array'
  AND jsonb_array_length(moves) > 0;
