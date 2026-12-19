## P2 - Android 1.11.1: `the previous session ended while on screen` 46 and 19 times in two logs

target: 1.12.1

Nothing since 1.11.1 touched the writer or the marker (`git log v1.11.1..origin/main -- frontend/src/lib/utils/appLog.ts` is empty). The line cannot say which of kill, crash or ANR it was; `ApplicationExitInfo` is read at start and writes one `[PROCESS_EXIT]` line (reason, importance, status) next to it ([mobile](../frontend/mobile.md#how-the-last-process-ended-is-written-at-the-next-start)), and that line was not in the aggregate this entry was written from.

**Build:** read the `[PROCESS_EXIT]` reasons of the two logs against the count; `REASON_LOW_MEMORY` or `REASON_SIGNALED` on screen points at memory (the log's own `[MEM]` lines), `REASON_CRASH_NATIVE` at the Rust side, `REASON_ANR` at a blocked main thread; then file the cause under its area. Cross-check with `bun tools/play-vitals/vitals.mjs` for the same versions.
