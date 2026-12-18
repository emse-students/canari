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
  `{ links: [{ linkId, status, ics }] }` with the RAW file. It keeps nothing: no cache, no table of
  events, no parse. A link that does not open yields a per-link status and the others still answer.
- **The device parses** (`frontend/src/lib/timetable/icsParser.ts`) and expands the recurrences for the
  window it shows ([decision](decisions/2026-12-18/calendrier-ics.md), item 5), so a hostile file can slow
  only the device of the person who added it. It runs on the main thread: its work budget (below) is
  the proof of termination, and the repo's workers are SharedWorkers under their own guard, which a
  one-shot parse did not justify.
- **Device snapshot**: the last parsed read is kept in localStorage (`ACCOUNT_KEY.timetableSnapshot`, wiped
  with the account) for instant and offline display; every opening re-reads. There is no refresh button.
- **Views**: desktop Semaine (default), Mois, Liste; phone Jour (default, 7-day strip, swipe) and Liste.
  "Mes liens" shows or hides each link, remembered on the account.
- **Details** (room, description, teacher) are shown only when the ICS provides them: room from LOCATION,
  teacher only from ORGANIZER CN or ATTENDEE ROLE=CHAIR, never invented.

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
- Abuse limits: per-user throttles (reads 12/min, tests and adds 10/min, writes 60/min) and a GLOBAL
  per-host cap (4 reads in flight and 60 a minute against one host, 2000 hosts tracked) so many accounts
  cannot make Canari the hammer of one site.
- Logs carry `https://host/...` only (`maskIcsUrl`); the token part of a link never reaches a log line.

Device (`icsParser.ts`), all bounds numbers in the file and proven by counting, never by a clock:

- **Work budget** `MAX_WORK` per file (one unit per candidate date, per wall-clock conversion, per list
  entry): the expansion stops and the result says `truncated`.
- A series is **fast-forwarded** to the window (a COUNT rule is walked from its start, within the budget).
- Lists (BYDAY, BYMONTHDAY, EXDATE, RDATE...) are read at `MAX_LIST` entries; a content line over
  `MAX_LINE` is dropped; `MAX_PROPS_PER_EVENT`; RDATE counts against the 4000-occurrence cap.
- The calendar zone is read line by line (no regex over the whole text); the zone cache holds only names
  of `Intl.supportedValuesOf('timeZone')` plus the Windows map, hits only.
- Supported: unfolding, TZID, all-day, DTEND/DURATION, RRULE (DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT,
  UNTIL, BYDAY with ordinals, BYMONTHDAY, BYMONTH, BYSETPOS), EXDATE, RDATE, RECURRENCE-ID overrides,
  CANCELLED. Unsupported rules are counted, not guessed.

## The secret

`TIMETABLE_KEY_ENCRYPTION_SECRET` (dev: `DEV_TIMETABLE_KEY_ENCRYPTION_SECRET`; social-service; 64 hex
characters from `openssl rand -hex 32`; each estate its OWN value; owner, 2026-12-18). Wired like
`LYDIA_KEY_ENCRYPTION_SECRET`: `env-manifest.tsv` (required on both estates), `render-env.sh` (the
render refuses a deploy without it or under 32 characters), the serve workflows, the compose files,
`.env.example`, and regenerated (never kept) by `env-from-prod.sh`. Rotated, every stored link becomes
unreadable and each person re-enters theirs. Unset, the section answers 503 on a write.

## Tests

Server: `ssrf-guard.spec.ts`, `ics-url.spec.ts`, `ics-fetch.spec.ts`, `host-limiter.spec.ts`,
`timetable.service.spec.ts` (including the no-cache guarantee, the off switch and the oracle),
`timetable.controller.spec.ts`. Frontend: `icsParser.test.ts` (every reviewer scenario, asserting
`work`), `api.test.ts`, `timetableLogic.test.ts`, `timetableStore.svelte.test.ts`,
`TimetableViews.svelte.test.ts`, `routes/timetable/page.svelte.test.ts`,
`SettingsTimetableSection.svelte.test.ts`, the navigation tests. The demo build serves a fictional ICS
file (`lib/demo/routes/timetable.ts`).
