## P3 - offline polish: composer images, comment media, the forms builder's reconnect trigger, the reels and the leaderboard caches (2026-11-30)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 15, 20, 24, 32, 52). Small,
and none loses what a member typed: the post composer's images before "Publier" are not in its draft
(held in memory, `postComposerDraft.ts`), nor is a GIF or an image of a comment; the forms builder's
autosave resends on the raw `window` `online` event rather than `connectivity.onReconnect` (a trigger to
try, fine, but not the shared signal); CanaReels keep no cache beyond what was already played (a "last N
reels" copy is the only gain, low value); the Minesweeper leaderboard and replay are not stored.
