## P3 - the iOS tab bar is built with four tabs then five on every cold start: the server's mail mode is not known until /api/version answers

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Read on the iPhone 12, `1.9.0-alpha.2`: `TabBarOverlay apply tabs=4`, then `apply tabs=5` 157-320 ms
later, on every cold launch. `serverMailMode()` (`stores/appVersionCheck.svelte.ts`) reads `off` until
the live answer, so `mailTabVisible()` is false at the first configuration. The rebuild is correct
since 2026-12-06 ([mobile](../frontend/mobile.md#the-native-ios-tab-bar)); only its visibility is left.

**Why it is not in the fix that made the rebuild correct.** The cached server answer lives in
`sessionStorage` (`canari:last_server_version_info`), which a cold launch does not keep; the only
`localStorage` fact is the call-answer HINT, read by one consumer. Seeding `serverMailMode()` itself
from a persisted value would move the whole mail lifecycle before the live answer - the client built
and the mailbox opened from a remembered password (`watchMailTab`), the mail route, and
`serverMailModeKnown()`, which the iOS background-refresh decision waits on. And the tab also waits on
the account's eligibility (`MailClient.readEligibility`), asynchronous on its own.

**The shape to weigh.** A `localStorage` fact written by every LIVE answer (like
`adoptLiveCallAnswerUnlockMode`), read only by the navigation bars' first `places`, with the
eligibility the device last read for that account; the live answer then corrects a stale value
through the existing rebuild path (`configuredIds` against `places`). **A persisted hint the live
answer corrects is an ACCUSATION, never the normal path**: it is logged at a level that accuses (the
persisted fact was wrong, with both values), and its rate is measured against the cold starts before
the hint is believed - a hint corrected on most launches is a defect of the hint, not a working one. Closed by the same reading as
the places-once fix (read PASS 2026-12-06), plus no `apply tabs=4` while the
persisted mode is `on`.

**Built 2026-12-06 with the offline cold start fix** ([mail-client](../mail-client.md#the-tab-offline-2026-12-06)): the `localStorage` hint (`canari.mail.mode.hint`) is written by every live answer and read by `mailTabMode()`, the display switch the bars go by; the strict `serverMailMode()` is untouched. What stays owed is the reading: no `apply tabs=4` on an iPhone cold start while the persisted mode is `on`, and the rate of `the persisted mail mode was wrong` lines against cold starts.
