## P3 - a call row is drawn from the text baked at write time, not from `callEvent.outcome` (CALL-WEB, 2026-10-26)

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

The record was rebuilt 2026-10-27 ([calls](../frontend/modules/calls.md#the-call-record-one-writer-a-typed-reason-2026-10-27)), and CALL-WEB-4..7 read `PASS` on `1.5.1-alpha.1` ([cross-client-testing](../cross-client-testing.md)). One piece left: render a call row from `callEvent.outcome` and `starterId` in `MessageBubble.svelte` (reads only `not-connected` today) through Paraglide, instead of the text `recordCallEnded` bakes per side (`callSystemMessages.ts`); the stored text stays the fallback for rows written before `callEvent`. Client only, one renderer and its test per outcome.
