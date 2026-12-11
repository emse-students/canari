# Readings: the Android emulator, the provoking test, and the owner's hand again (owner, 2026-12-11)

Three answers to one question about the `1.10.1` readings ([campaign](../../readings-campaign-1-10-1.md)). Builds on [2026-12-07](../owner-decisions-of-2026-12-07.md) and [2026-12-10](../2026-12-10/zero-readings-owed-before-the-next-stable.md).

1. **"Oui, emulateur".** UI-only Android readings (display, navigation, Minesweeper, forms) may be
   taken on the official Android emulator installed on the lead's PC, in parallel with the other
   sittings. The real Mi 9T keeps everything hardware-bound: push and FCM, calls, camera, battery,
   OEM restrictions, biometrics. Applied as bucket **I** (criterion "emulator or Mi 9T" on the
   campaign page); entries are re-bucketed by a separate pass per bucket.
2. **"Oui, test qui le provoque".** A reading that waits for a rare event nobody can cause by hand
   (a `[ROW_HEALTH]` episode in production, a network cut at an exact instant) is CLOSED by an
   automated, reproducible test that provokes the event and asserts the behaviour. The test stays in
   CI; a field observation is a bonus, not a debt. Applied as bucket **T**.
3. **"Considerees comme passees".** The two school-mail readings (bucket F) are closed as passed,
   like every owner's-hand reading under item 4 of the 2026-12-07 decision, so the school mail is no
   longer an exception. The Lydia-only halves are owner's hand too: a Lydia sandbox Business needs
   the owner's Lydia console (found by the fixtures pass).

**Charter.** Principle 7 (simplicity) and the 2026-12-07 reasoning: a reading nobody but the owner
can take is not kept open. Principle 8 (durability) is served by 2: a test in CI outlives a reading.
No principle is broken; the order of the charter is untouched.

**Applied.** Deleted: the mail relay places entry and the iPhone periodic mail check entry (F), and
"Payer en direct" after a failed card payment (its only precondition is a failed Lydia sandbox
payment, so nothing else was left). Narrowed with a dated note: the forms resume and cash-hold entry
keeps only its cash half. Bucket F is no longer valid in `tools/backlog-plan/plan.mjs`, I and T are,
and `READING_CEILING` goes 109 -> 106 (3 closed).
