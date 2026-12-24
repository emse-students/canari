# Readings owed - the buckets, the guard and how to close one

**Purpose.** How a reading is classified, taken and closed. The readings themselves are the
`Reading owed - ` entries of [backlog.d](backlog.d/README.md), listed by version in the
[plan](plan.md#readings-owed); each entry carries its own triage, so this page holds only the rules.
The page keeps its name for the links that point at it (the `1.10.1` stable shipped with zero owed).

## Where it lives

- The entries: `docs/wiki/backlog.d/`, titled `Reading owed - `, with three lines under `target:`:
  `reading-bucket:`, `reading-when:` (`now` or `next-alpha`) and `reading-procedure:`
  ([README](backlog.d/README.md)).
- The guard: `tools/backlog-plan/plan.mjs` (the `READING_CEILING` constant and `--owed <version>`) and
  `.github/scripts/tests/backlog-plan.test.mjs`, run by CI.
- The stable gate: [gate 9](cicd.md#gate-9-a-stable-is-refused-while-a-reading-is-owed-2026-12-11).

## Buckets

| Bucket | Where the reading is taken |
| --- | --- |
| C | web and dev: the cross-client harness, headless Chrome, dev test accounts |
| D | the Mi 9T |
| E | the iPhone 12 |
| G | production, read-only |
| I | the official Android emulator on the lead's PC, for a reading whose substance is the screen only |
| T | closed by a provoking test, see below |
| H | not a reading: a build |

A stale reading or one needing the owner's own hand has no bucket: it is deleted (considered passed).

## Rules in force

- **A reading the lead can take is taken, never left owed**, and a takeable reading is done, never
  deleted, because "owed" must not become the default state
  ([decisions](decisions/owner-decisions-of-2026-11-27.md),
  [2026-12-10](decisions/2026-12-10/the-plan-splits-into-1-10-1-and-1-10-2.md)).
- **A reading that needs the owner's own hand is considered passed and deleted**, school mail
  included since 2026-12-11 ([decisions](decisions/owner-decisions-of-2026-12-07.md)).
- **A `Reading owed - ` entry without bucket, when and procedure fails the test**, because an entry
  with no procedure cannot be taken by anyone but its author.
- **Retitling an entry "Reading owed" when only a reading is left is how a half-closed chantier
  stays open**; and a reading is never retargeted forward at a stable, because one that never closes
  is carried, not owed.
- **The count has a ceiling**: more readings than `READING_CEILING` fails, so a new reading raises the
  constant in the same pull request, in plain sight; lower it as readings are taken.
- **A stable is gated on its readings**: `bun tools/backlog-plan/plan.mjs --owed <version>` exits 1
  while any reading targets that version.
- **Emulator or Mi 9T**: a reading that only needs the Android UI (display, navigation, forms,
  Minesweeper) goes to the emulator, in parallel with other sittings; anything bound to hardware or
  the vendor's Android (push and FCM, calls, camera, battery, OEM restrictions, biometrics) stays on
  the Mi 9T; in doubt it is bucket D
  ([seats](../../tools/cross-client-harness/README.md#emulator-seats-e1-e2)). A seat whose account is
  at the 15-device limit cannot enroll, so free its stale devices first.
- **Never take a reading destructively**: dev-only reversible writes go on the allowlist, the bench
  phones are never uninstalled from. The dev accounts and seats a procedure names are mapped in
  [dev-environment](infrastructure/dev-environment-deploy.md#the-reading-fixtures-on-dev).
- **A failed reading is not closed**: it becomes a P1 or P2 fix entry.

### T - closed by a provoking test

A reading that waits for a rare event nobody can cause by hand (a `[ROW_HEALTH]` episode in
production, a network cut at an exact instant) is closed by an automated, reproducible test that
provokes the event and asserts the behaviour; the test stays in CI and a field observation is a bonus,
not a debt. The entry's PASS line names the test file and **the test is proved by a mutation** (it
fails with the behaviour removed); the entry is deleted when the test is merged and green.

## Closing a reading

Take it, then delete the entry (or, when part of the chantier remains, retitle it to name what is
LEFT). Four ways: take it on the bench (Mi 9T, iPhone, web, dev), take it on the emulator (bucket I),
write the provoking test (bucket T), or count it passed when it needs the owner's own hand. Lower
`READING_CEILING` by the number closed.

## See also

[plan](plan.md#readings-owed), [durable-rules](durable-rules-ci-shipping-and-hygiene.md),
[device-verification](device-verification.md).
