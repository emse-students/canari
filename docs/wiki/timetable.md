# Calendrier - the user's own timetable, read from ICS links

The "Calendrier" section (`/timetable`, social-service `/api/timetable`) shows the signed-in user's own
timetable, read from ICS links they paste. It is separate from the associations' Agenda (`/calendar`)
and shows no association event. Decisions: [calendrier-ics](decisions/2026-12-18/calendrier-ics.md).

## Shape

- **Activation** is per user, like Mail: `timetable_settings.enabled`. The navigation entry (place
  `timetable`, gate `timetable`) and the dashboard row appear only once it is on. A read for an account
  whose section is off answers 403 `TIMETABLE_OFF` and fetches nothing.
- **Links**: up to 8 per user (`timetable_links`), each with a name and a colour. `webcal://` is rewritten
  to https; the same link added twice is stored once. The URL is sealed with the secret box
  (`common/secret-box.ts`, AES-256-GCM, purpose `timetable-link`, context `timetable:<userId>:<linkId>`)
  under its OWN secret `TIMETABLE_KEY_ENCRYPTION_SECRET`, and follows the account. Account erasure deletes both tables.
- **The server is a fetch relay, it does not parse.** `GET /api/timetable/feeds` fetches each link on
  demand (SSRF guard, size cap, content-type and `BEGIN:VCALENDAR` checks) and answers
  `{ links: [{ linkId, status, ics }] }` with the RAW file. It keeps no lesson: no cache, no table of
  events, no parse (the member's personal layer is elsewhere: [below](#the-personal-layer-2026-12-19)). A link that does not open yields a per-link status and the others still answer.
  A HIDDEN link is not read at all (the client would drop it, and the read costs the school's host).
  The answer is bounded in total: `MAX_RELAY_BYTES` = 2 MiB of file text across the links (a year of
  lessons is a few hundred KB, so eight ordinary links fit), taken in link order, the rest answered
  `too_large`; a body holding a C0 control byte other than TAB, LF, CR is refused (`not_ics`), because
  each costs six bytes once in JSON. With that, a character costs at most two bytes in the answer.
- **The device parses** (`frontend/src/lib/timetable/icsParser.ts`) and expands the recurrences for the
  window it shows ([decision](decisions/2026-12-18/calendrier-ics.md), item 5), so a hostile file can slow
  only the device of the person who added it. It runs in a dedicated Web Worker
  (`icsParser.worker.ts`, one per opening, ended as soon as it answers; `icsParseClient.ts`) so even a
  parse that spends its whole budget never holds the interface; the work budget (below) is the proof
  of termination, `workerScope.test.ts` the proof that the worker loads. There is no main-thread path.
- **Device snapshot**: the last parsed read is kept in localStorage (`ACCOUNT_KEY.timetableSnapshot`, wiped
  with the account) for instant and offline display; every opening re-reads. There is no refresh button.
- **Views**: desktop Semaine (default), Mois, Liste; phone Jour (default, 7-day strip, swipe) and Liste.
  **Previous / next move by one week in every view but Mois** (`stepAnchor`); on the phone Jour they flank the
  week strip and keep the weekday, the grid swipe still moves by one day
  ([decision](decisions/2026-12-21/calendrier-week-arrows.md)).
  "Mes liens" shows or hides each link, remembered on the account.
- **A lesson on a desktop**: hovering shows a card beside it (`TimetableHoverCard`, portalled to the body
  because a backdrop ancestor would offset a `fixed` card); a CLICK pins it (interactive, focused, with the
  description) until a press elsewhere, Escape or a click on another lesson. A phone opens a bottom sheet.
  No side panel. The "your link, we keep nothing" sentence is not on any lesson; `timetable_privacy` on the
  settings page says it. [Decision](decisions/2026-12-19/calendrier-pinned-card-and-subject-colours.md).
- **Blocks**: the title wraps over the lines the height allows, then time/room, then teacher
  (`blockLayout.ts`). Tinted by subject (`subjectColor.ts`, eight `--color-subject-N` tokens; the link's
  colour is the left edge); an override record plugs in for the later per-subject editing.
- **Header**: links and settings are icon buttons in the title row (`PageHeader inlineActions`).
- **Details** (room, description, teacher) are shown only when the ICS provides them: room from LOCATION,
  teacher only from ORGANIZER CN or ATTENDEE ROLE=CHAIR, never invented.

## The personal layer (2026-12-19)

**What the server keeps, exactly (amended 2026-12-19, it used to read "nothing").** About the LESSONS: still nothing (the
relay above caches no event). About the links: what it kept (name, colour, hidden, the URL sealed under the server secret).
About the member's PERSONAL LAYER - hidden sessions, notes, own slots, subject colours: **nothing in any table**. The layer is
kept on each device sealed under the device key and travels between the member's devices only as MLS ciphertext, in
snapshot frames `calendar_personal` on the account's own "Mes notes" thread, like "Tout marquer comme lu"; the delivery
service holds ciphertext it cannot read, as for any message. No new key, no new endpoint, no migration. Decision,
merge rule, identity, purge and limits: [calendrier-personal-layer-in-mes-notes](decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md).

- **Code**: `timetable/personalLayer.ts` (pure model: merge, bounds, snapshot, identity, orphans, `applyLayer`),
  `personalLayerSync.ts` (sealed copy under a Web Lock, carrier, send, receive, answer by the sender's claims, the purge job:
  two reads that say something different around the lesson (`readIdentity`), entries stamped with their derivation version `o`), `personalLayerLost.ts` (the content-free dropped-snapshot flag),
  `utils/chat/selfThreadTree.ts` ("Mes notes" confirmed from the MLS tree), `personalFloors.ts` (the floors: deleted notes and removed links, never released), `personalLayerFrame.ts` (the event name),
  `personalLayerStore.svelte.ts` (the screens' reactive layer and gestures), the receiving branch `applyCalendarPersonal` in
  `mls-client/messagePipeline/systemMessageHandler.ts`, the carrier registered by `ChatBackgroundService.svelte`, the
  parser's `occ` (a session's occurrence key).
- **Tests**: `personalLayer.test.ts` (merge permutations, bounds, snapshot, identity, hide filter, purge),
  `personalLayerSync.test.ts` (devices exchanging snapshots: no self thread, new device, concurrent edits, refusals, a
  send-back storm that must end, an unreadable and an unopenable copy, the lost flag, the distinct-file purge, notes that never age, the `past` refusal, the `o` gate, parked copies, age-out),
  `personalLayerStore.svelte.test.ts`, `systemMessageHandler.calendarPersonal.test.ts`, `icsParser.test.ts` (`occ`).
- **Screens**: the page filters through `applyLayer(...).shown` (list, week, day, month); the lesson card and the phone sheet
  show the note and the actions (hide, note field, delete an own slot); "Ajouter un creneau" sits in the page header
  (`TimetableSlotForm`); the Calendrier settings hold "Cours masques" (list with titles from the layer) and a per-subject
  colour picker (`SettingsTimetablePersonal`, token `subject-N` or `auto`) feeding `subjectColor`'s overrides.

## Security (P1, SSRF, and a stranger's file)

Server (`ics-url.ts`, `ics-fetch.ts`, `host-limiter.ts`, `common/ssrf-guard.ts`):

- https only (after the webcal rewrite), no credentials, port 443 only, at most 2048 characters.
- Private, loopback, link-local, metadata, 6to4 (`2002::/16`), Teredo, site-local, local-use NAT64,
  discard and documentation ranges are refused AFTER DNS resolution, and the connection is pinned to the
  checked address (`ssrfSafeLookup`), so a rebinding answer cannot swap it. `ssrf-guard.ts` mirrors
  chat-delivery's `url-guard.ts`: keep the address tables in sync (both specs carry the same table).
- One deadline (8 s) bounds the whole read INCLUDING each hop's pre-flight DNS (raced against it; the
  resolver also has its own 3 s ceiling, since a pending `getaddrinfo` cannot be cancelled). 1 MiB cap,
  3 redirects at most (each re-checked), content-type allowlist, VCALENDAR prefix.
- **One answer for "resolves to a private address" and "does not resolve"** (422 `TIMETABLE_URL_REFUSED`):
  a different one would tell a user which internal names exist.
- Abuse limits: per-user throttles (reads 12/min, tests and adds 10/min, writes 60/min) and a per-host
  limiter (`host-limiter.ts`), keyed on the host lower-cased without its trailing dot (so every link of
  one portal counts together, whatever its token): 4 reads in flight and 120 a minute against one host
  for everyone, of which ONE account has at most 2 in flight and 16 a minute (a share: it takes eight
  accounts to reach the host's minute, never one). A read that finds the host busy WAITS, in arrival
  order, bounded by its own 8 s deadline (so no timer lives in the limiter), and is refused only when a
  minute budget is spent or 256 reads already wait. At most 16 relays run at once whatever the hosts
  (16 MiB transient memory). The host table (2000) never refuses a new host: the oldest idle entry is
  forgotten. Two reads of the same link at once share ONE request to the host (`inflight` in
  `ics-fetch.ts`). The limiter is taken BEFORE the pre-flight DNS. `links/test` needs the section on.
- **Redirects are not an oracle**: past the first hop, "refused" (private address, bad target) and "did
  not resolve" are both told as `unreachable`; the log keeps them apart.
- Logs carry `https://host/...` only (`maskIcsUrl`); the token part of a link never reaches a log line.

Device (`icsParser.ts`), all bounds numbers in the file and proven by counting, never by a clock:

- **Work budget** `MAX_WORK` per file; a unit is a real inner iteration (one per candidate date, per
  list entry examined, per weekday position computed; `INSTANT_COST` = 10 per wall-clock conversion):
  the expansion stops and the result says `truncated`. The tests count `Date.UTC` and `Intl`
  `formatToParts` calls from outside to prove the budget bounds the real work.
- A series is **fast-forwarded** to the window, minus the length of one occurrence; a COUNT series too
  where the occurrences skipped are a sum (DAILY, and WEEKLY with weekdays only), otherwise it is walked
  from its start within the budget. A period that selects nothing still stops the rule at the window end.
- BY* lists are deduplicated and range-checked (400 copies of `MO` are one `MO`; a list with no valid entry,
  such as `BYMONTHDAY=32`, makes the rule unreadable and is counted `unsupported`); INTERVAL is capped
  at `MAX_INTERVAL`.
- Lists (BYDAY, BYMONTHDAY, EXDATE, RDATE...) are read at `MAX_LIST` entries; a content line over
  `MAX_LINE` is dropped; `MAX_PROPS_PER_EVENT`; RDATE counts against the 4000-occurrence cap.
- The calendar zone is read line by line (no regex over the whole text); the zone cache holds only names
  of `Intl.supportedValuesOf('timeZone')` plus the Windows map, hits only.
- Supported: unfolding, TZID, all-day, DTEND/DURATION, RRULE (DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT,
  UNTIL, BYDAY with ordinals, BYMONTHDAY, BYMONTH, BYSETPOS), EXDATE, RDATE, RECURRENCE-ID overrides,
  CANCELLED. Unsupported rules are counted, not guessed.

## The feed card

Owner, 2026-12-19 ("comme la carte mail"): `CalendarActivationCard` in the feed, right after the school
mail card, the Alumni-link pattern on `FeedPromptCard`: one line, "Ton emploi du temps dans Canari",
and "Activer". Shown only while the account is KNOWN (`timetableAccount()`) and the section is OFF, so
it leaves by itself once the section is on. Dismissed means gone from durable state: the help
`prompt-calendar-activation` in the account's server-side `help_seen` (on the three help-id lists).
The account is known because AppSidebar's `watchTimetableTab` loads it on `/posts`; until then the card
stays hidden. "Activer" runs `activateTimetable` in `timetableStore.svelte.ts`, the SAME function as the
page's own "Le Calendrier est désactivé - Activer" button (the page passes an anchor and so reads at
once; the card passes `null`, the page it lands on reads on mount). It lands on `/timetable`, which
offers "Ajouter un lien", one more hop to `/settings/timetable`, where the link is pasted; a refusal is
written on the card (and logged), never swallowed. Test: `CalendarActivationCard.svelte.test.ts`.

## The secret

`TIMETABLE_KEY_ENCRYPTION_SECRET` (dev: `DEV_TIMETABLE_KEY_ENCRYPTION_SECRET`; social-service; 64 hex
characters from `openssl rand -hex 32`; each estate its OWN value; owner, 2026-12-18). Wired like
`LYDIA_KEY_ENCRYPTION_SECRET`: `env-manifest.tsv` (required on both estates), `render-env.sh` (the
render refuses a deploy without it or under 32 characters), the serve workflows, the compose files,
`.env.example`, and regenerated (never kept) by `env-from-prod.sh`. Rotated, every stored link becomes
unreadable and each person re-enters theirs. Unset, the section answers 503 on a write.

## Readings taken on dev (2026-12-24)

Taken on `dev.canari-emse.fr` (`1.12.3-alpha.2`) with the cross-client rig: W1 and W3 (two Chrome profiles, ONE test
account, so two devices of one member), the Mi 9T as a third device (a Tauri debug build), through ICS links to fictional
files (a handful of lessons with a weekly series, a Windows zone name on two of them; and one of 989 KB, 2600 weekly series).
No real portal link was used: the four help steps against the real portal and the quirks of the real file need a real student's link, i.e. the owner's own hand, so that reading is considered passed and deleted ([decisions](decisions/owner-decisions-of-2026-12-07.md)). Non-IANA time-zone names beyond the Windows map fall back to Europe/Paris and are counted, not read.

The iPhone leg (the same layer received on the bench iPhone) is dropped (2026-12-24, rule of 2026-12-07: the iPhone is not detected and the owner deferred it); the layer is the same web code path as the Mi 9T and the web profiles, which passed.

| Reading | Verdict | Evidence |
| --- | --- | --- |
| A note, a hide and an own slot made on W1 reach W3 | PASS | the three show on W3 after one opening, the note text identical |
| A note made on W3 reaches W1 | PASS | the note reads back on W1 after a reload |
| The same layer reaches the Mi 9T, with the "Cours masques" list and the note in the bottom sheet | PASS | own slot present, the hidden lesson absent from the day, the list row and the W3 note in the sheet |
| A device added afterwards (W3 wiped by `newdevice.mjs`) receives the layer from its first opening | PASS, with a delay | the first openings in the minutes after the enrolment logged `no self thread yet, the change stays owed` (the design: the device holds no "Mes notes" until another device's Welcome lands); the first opening after the thread was held (a browser restart and the PIN) logged `snapshot ... received merged=true` at once and showed the hide and the own slot. The Welcome took longer than three minutes to land |
| A note on a session the school removed disappears silently after the next read | PASS, after TWO different reads | one read of a file without the lesson kept the note (the two-identity proof of the [decision](decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md) holds); a second read of a file without it, with another lesson added around, erased it: the file put back, the lesson drew with an empty note and no message |
| Day view swipe, both directions | PASS on the Mi 9T | a swipe on the grid moves one day each way; on an EMPTY day the swipe surface is only the height of the empty-state block (a swipe below it does nothing), as the code says |
| Bottom sheet, settings screen | PASS on the Mi 9T | the sheet carries the lesson, the note field and the two actions; the settings screen lists the link, the colours and the form |
| A large file parses without a visible stall | PASS on the Mi 9T | 989 KB, 2600 weekly series: the parse ran in the worker (`parsing 2 file(s) in a worker`, 475 ms), the page logged three main-thread tasks of 233-277 ms in the whole opening, none longer; the read is `truncated` by the work budget (87 398 units), as designed, and the 1.3 MB of two reads is over the snapshot cap, so no offline copy is kept (said in the log) |
| Non-IANA zone names | PASS for the two names tried | `W. Europe Standard Time` and `Romance Standard Time` both land on Paris time (a 14:00 lesson drew at 14:00) |

**Found and fixed in the same pull request.** Opening `/settings/timetable` as the FIRST page of a session showed
"Tu n'as masque aucun cours" and no subject colour although a lesson was hidden: the screen asked for the layer before the
device key existed, its early return was silent, and the reload the carrier's arrival tells followed `ownerId` (still null)
instead of the account asked for. `personalLayerStore.svelte.ts` now remembers who was asked for (`wantedFor`), and both early
returns log. Test: `personalLayerStore.svelte.test.ts`, "a screen opened before the device key exists" (it fails with the
old listener condition).

## Tests

Server: `ssrf-guard.spec.ts`, `ics-url.spec.ts`, `ics-fetch.spec.ts`, `host-limiter.spec.ts`,
`timetable.service.spec.ts` (including the no-cache guarantee, the off switch, the oracle, the relay
budget and the JSON size), `timetable.controller.spec.ts`. Frontend: `icsParser.test.ts` (every reviewer
scenario, asserting `work` and the counted primitives), `icsParseJob.test.ts` (the worker's job and
client), `api.test.ts`, `timetableLogic.test.ts`, `timetableStore.svelte.test.ts`,
`TimetableViews.svelte.test.ts`, `routes/timetable/page.svelte.test.ts`,
`SettingsTimetableSection.svelte.test.ts`, the navigation tests. The demo build serves a fictional ICS
file (`lib/demo/routes/timetable.ts`).
