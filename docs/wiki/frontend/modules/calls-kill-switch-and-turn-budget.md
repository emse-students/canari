# Calls: the server's kill switch and the metered TURN budget

Part of the [calls module](calls.md) (B12 and B7 of [the rollout](calls-production-rollout.md)).

## The kill switch: `platform_config.calls_mode`

| Value | What the server allows |
|---|---|
| `off` (the default, migration 014) | nothing starts: `initiate`, `ring`, `room-token` and `ice-servers` answer 403 `CALLS_DISABLED` |
| `audio` | every call, except a ring that asks for video: 403 `CALLS_VIDEO_DISABLED` |
| `audio_video` | everything |

- **Where it lives.** One column on core-service's singleton row (`014_platform_config_calls_mode.sql`, a CHECK
  holds the three values), set by a global admin at `/admin/platform` through `PATCH
  /api/users/admin/platform` (`callsMode`). A change is logged at `warn` with its actor. The page sends ONLY the
  fields changed since it loaded (a form left open while another admin closed calls used to PATCH every field
  back and silently re-open them); with no snapshot (the load failed) the save is REFUSED
  (`admin_platform_save_needs_load`): sent whole it would write the placeholders (calls `off`, floor `0.0.0`).
  The three values are spelled in five places (the CHECK, core's entity, chat-delivery's reader,
  `utils/appVersion.ts` `CALLS_MODES`, the admin page), and `utils/callsModesAgree.test.ts` fails the day one
  drifts. No `testers` value exists: pre-release builds talk to dev, whose own row is its own switch.
- **Who enforces it.** chat-delivery-service reads the row with plain SQL on EVERY request that starts or joins a
  call (`utils/calls-mode.ts`, `CallsService.assertCallsOpen`), never cached, so a kill holds from the next
  request. A missing row reads as `off` AND logs at error (`platform_config row 1 is MISSING`), so a lost row is
  not mistaken for an admin's `off`; a value outside the three THROWS. `ring-end` and `presence` are never
  gated: they stop or record a call.
- **How far `audio` is enforced.** On the server ONLY by the ring's DECLARED `hasVideo`. `initiate`,
  `room-token` and `ice-servers` take no media kind. The client hides the video button and the camera-on
  control; the server cannot see the media (peer to peer), so a MODIFIED client could turn its camera on inside
  an `audio` call (a renegotiation through the relay, which reads no mode; it costs the server nothing, relayed
  bytes are on the meter).
- **What it cannot do.** A connected call is peer to peer and never touches the server again: it runs to its
  end. The switch stops every new call, every callee still to answer and every new TURN credential.
- **What the client does.** `GET /api/version` publishes `calls: { mode }`; `serverCallsMode()`
  (`stores/appVersionCheck.svelte.ts`) reads it, `off` until an answer came (absent or unknown reads `off`).
  `utils/callsAvailability.ts` joins it to the build switches: the audio button needs `CALLS_ENABLED` and a mode
  other than `off`; the video button and the in-call camera control need `CALLS_VIDEO_ENABLED` and
  `audio_video` to turn the camera ON (the control stays while the camera runs, so a mode dropped to `audio`
  mid-call never leaves a camera nothing can stop). **The minimised bar (`CallBanner`) carries the same camera
  control in BOTH states** (owner, 2026-11-08), the same gate and the same `toggleVideo`
  (`CallBanner.svelte.test.ts`). Three more readers act once an answer exists (`callsAvailableAnswered()` awaits
  `refreshAppVersionCheck` when no answer came yet, so an invite beating `/api/version` is judged on the answer):
  the incoming-invite gate in `CallService.handleCallSignal` (an answered `off` does not ring, logged),
  `handleCallSignalForChat` (a MISSED call instead of "call started"), and the session-start
  `/api/calls/sibling-status` check. The per-conversation permission control uses
  `callsAvailable(serverCallsMode())` and is hidden while off. The session cache of `/api/version` stores the
  WIRE shape (`serverVersionInfoToWire`). A refusal at any setup step carries its code (`CallInitiateError`, also
  for `ring` and `ice-servers`) and `describeCallFailure` words it (`call_calls_disabled`,
  `call_video_disabled`): the call ends as a refused setup, with no missed-call line when it failed before the
  invite.
- An EXISTING dev database gets the migration's `off` and must be opened once at `/admin/platform`
  ([backlog](../../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).
- Answering without the app lock was a second switch (`call_answer_unlock_mode`), removed 2026-12-26: see
  [answering without the app lock](calls-answer-without-app-lock.md#how-b-is-built).

## The TURN budget reads Cloudflare's meter

The budget was once a Redis ESTIMATE (call duration x 3000 kbps per device, every call counted as relayed):
950 GB read as ~350 call-hours a month, after which every call would have been refused. Counting `relayed=yes`
from the client's path is a claim the server cannot verify (and the client's line can be wrong). The budget now
reads what Cloudflare METERED.

- **The budget value** (`readTurnBudget`, `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB`, an optional GitHub secret per
  estate, `silent` in `env-manifest.tsv`): UNSET or empty is the default 950 GB. **An explicit `0` is the
  owner's decision of 2026-10-21: calls stay open but are STUN only, never relayed**: `ice-servers` answers STUN
  only with its own code `TURN_DISABLED` (never `TURN_BUDGET_REACHED`, which would read as a spent month),
  without asking the meter and BEFORE the TURN secrets are checked (an estate at 0 needs none and never answers
  503). Logged per call at `log`; a call that cannot connect says `call_relay_disabled`, not the outage
  sentence. Anything but a whole number (digits AND a safe integer) is read as 0 with the same code, logged at
  ERROR per call and per report, and `render-env.sh` refuses to deploy it (`whole_number`). Credentials issued
  before the switch keep relaying until `CLOUDFLARE_TURN_TTL_SECONDS` (2 h). Dev and production share ONE
  Cloudflare account and one free allowance; each estate's budget is its own value
  (`DEV_CLOUDFLARE_TURN_MONTHLY_BUDGET_GB`), the meter is the account's.
- **The meter** (`services/turn-usage-meter.service.ts`): Cloudflare GraphQL analytics, dataset
  `callsTurnUsageAdaptiveGroups`, `sum { egressBytes }` for the WHOLE ACCOUNT from the first of the UTC month to
  today (the budget's period is the UTC calendar month, which may not be Cloudflare's billing cycle: the cap is
  ours). Configuration: `CLOUDFLARE_ACCOUNT_ID` (32 hex) and `CLOUDFLARE_TURN_ANALYTICS_TOKEN` (Account
  Analytics read), `env-manifest.tsv` `warn` on both estates. One reading is reused 60 s
  (`turn:metered:<YYYY-MM>`), concurrent setups share ONE reading in flight; the TURN CREDENTIALS are never shared
  (a credential is a member's for its TTL). Every request to Cloudflare carries `AbortSignal.timeout(5000)`.
- **The query**: endpoint `https://api.cloudflare.com/client/v4/graphql` (the bare `/graphql` answers 10404);
  the filter is `date_geq` / `date_leq` (whole UTC days). The window a query may span is NOT assumed: the meter
  first asks `settings { callsTurnUsageAdaptiveGroups { enabled maxDuration notOlderThan } }` (cached an hour,
  `turn:metered:settings`) and `dateChunks` splits the days into whole-day ranges no wider than `maxDuration`,
  aliased sub-queries (`c0`, `c1`...) in ONE request, each grouped by `dimensions { date }`. (Measured:
  `maxDuration = notOlderThan = 2764800`, 32 days, so a month is one chunk.) A `maxDuration` under a day is
  refused too (an under-count is a budget that never trips).
- **Every readable day is re-asked; only days past retention come from storage.** Each reading asks for EVERY
  day of the month still inside `notOlderThan` and overwrites the Redis hash `turn:metered:days:<YYYY-MM>`
  (nothing is frozen while Cloudflare can still correct it). Only a day Cloudflare RETURNED a group for is
  stored, never a day with no group as 0; `covered_from` records how far back readings reached. A day that has
  left the retention is summed from its stored total (or counted no relay if covered with no group); a day never
  read makes the meter unavailable.
- **A meter that cannot be read withholds TURN, never the call** (a typed degradation, not a fallback).
  Unconfigured, unreachable, an HTTP or GraphQL error, no visible account, a dataset not enabled, a non-number:
  `ice-servers` answers 200 with STUN only (`stun:stun.cloudflare.com:3478`) and `turn: { status: 'unavailable',
  code: 'TURN_METER_UNAVAILABLE' }`; a spent budget answers the same with `TURN_BUDGET_REACHED`. Both log at
  ERROR (`[ICE] call=<id> TURN withheld (<CODE>)`), the client logs `[Call] ERROR: TURN relay withheld by the
  server (<CODE>) - direct path only`, and a call it cannot connect (both behind NAT) says
  `CallRelayWithheldError` -> `call_relay_withheld`. WHY: a 503 failed EVERY call, including the free ones
  between reachable peers, because a third-party analytics API had a bad minute; minting credentials without a
  reading would spend what the budget caps. A failure is remembered 30 s (`turn:metered:unavailable`).
  TURN NOT CONFIGURED AT ALL (`CLOUDFLARE_CALLS_API_TOKEN` / key id unset) is still a 503: a deployment defect.
- **The report** (`CallsService.reportTurnMeter`, hourly and once a minute after boot): `[TURN-METER] <YYYY-MM>
  (UTC calendar month): x/y GB metered egress (z%)` at `log`, at ERROR when the budget is reached or the meter
  is unavailable while calls are open, and NOTHING while `calls_mode` is `off`. WHY A REPORT AND NOT A FAILED
  DEPLOY: a revoked or mis-scoped token is invisible to a deploy, and a `required` key would block every
  production deploy while calls are off.
- Limits, named: credentials already issued stay valid 2 h, so the overshoot is what the outstanding
  credentials relay plus the meter's lag (minutes).

## Open

The per-date usage query itself (`dimensions { date }`, `orderBy: [date_ASC]`) is read on production by the
preflight line P6 ([rollout](calls-production-rollout.md#the-production-server-preflight)); a refusal names
itself in the `[ICE]` error line.

## How to verify

`turn-usage-meter.service` and `calls.service.spec.ts` (budget 0, unreadable meter, spent budget, the chunks and
stored days), `callsModesAgree.test.ts`, `callsAvailability` tests, `CallBanner.svelte.test.ts`.
