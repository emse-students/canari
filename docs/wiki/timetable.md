# Calendrier - the user's own timetable, read from ICS links

The "Calendrier" section (`/timetable`, social-service `/api/timetable`) shows the signed-in user's own
timetable, read from ICS links they paste. It is separate from the associations' Agenda (`/calendar`)
and shows no association event. Decisions: [calendrier-ics](decisions/2026-12-18/calendrier-ics.md).

## Shape

- **Activation** is per user, like Mail: `timetable_settings.enabled`. The navigation entry (place
  `timetable`, gate `timetable`) and the dashboard row appear only once it is on.
- **Links**: up to 8 per user (`timetable_links`), each with a name and a colour. `webcal://` is rewritten
  to https. The URL is sealed with the secret box (`common/secret-box.ts`, AES-256-GCM, purpose
  `timetable-link`, context `timetable:<userId>:<linkId>`) and follows the account. Account erasure deletes both tables.
- **Reading**: `GET /api/timetable/events?from&to` fetches each link on demand, parses, and returns the
  occurrences of the window. **The server keeps no course**: no cache, no table of events. A link that does
  not open yields a per-link status `unavailable` and the other links still answer.
- **Device**: keeps its last read (localStorage `ACCOUNT_KEY.timetableSnapshot`, wiped with the account) for
  instant and offline display, and re-reads on every opening ("Lecture en cours"). There is no refresh button.
- **Views**: desktop Semaine (default), Mois, Liste; phone Jour (default, 7-day strip, swipe) and Liste.
  "Mes liens" shows or hides each link, remembered on the device.
- **Details** (room, description, teacher) are shown only when the ICS provides them: room from LOCATION,
  teacher only from ORGANIZER CN or ATTENDEE ROLE=CHAIR, never invented.

## Security (P1, SSRF)

- `ics-url.ts`: https only (after the webcal rewrite), no credentials, port 443 only, at most 2048 characters.
- `ssrf-guard.ts` (mirror of chat-delivery's `url-guard.ts`: keep the address tables in sync): private,
  loopback, link-local and metadata addresses are refused AFTER DNS resolution, and the connection is
  pinned to the checked address (`ssrfSafeLookup`), so a rebinding answer cannot swap it.
- `ics-fetch.ts`: 8 s total budget, 2 MiB cap, 3 redirects at most (each re-checked), content-type allowlist,
  body must start with `BEGIN:VCALENDAR`. Failures are typed (`IcsFetchError.kind`).
- Rate limits per user (`UserResourceThrottlerGuard`): reads 12/min, tests and adds 10/min, writes 60/min.
- Logs carry `https://host/...` only (`maskIcsUrl`); the token part of a link never reaches a log line.
- `ics-parser.ts` is bounded (4000 occurrences per window, 5000 events, 400-day window): UNFOLD, TZID
  through Intl (plus a Windows zone map, Europe/Paris by default), all-day, DTEND/DURATION, RRULE
  (DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL, BYDAY with ordinals, BYMONTHDAY, BYMONTH, BYSETPOS),
  EXDATE, RDATE, RECURRENCE-ID overrides, CANCELLED. Unsupported rules are counted, not guessed.

## The secret

No new secret: the Lydia key secret `LYDIA_KEY_ENCRYPTION_SECRET` is reused, with an independent HKDF key
per purpose. The cost is rotation coupling: rotating it makes every stored link unreadable (the user re-enters
them, exactly as for the Lydia keys). A dedicated `TIMETABLE_KEY_ENCRYPTION_SECRET` would be an owner gesture
(a GitHub secret on each estate) and a one-line change of the env name at the call site.

## Tests

Server: `ssrf-guard.spec.ts`, `ics-url.spec.ts`, `ics-fetch.spec.ts`, `ics-parser.spec.ts`,
`timetable.service.spec.ts` (including the no-cache guarantee), `timetable.controller.spec.ts`.
Frontend: `timetableLogic.test.ts`, `timetableStore.svelte.test.ts`, `TimetableViews.svelte.test.ts`,
`routes/timetable/page.svelte.test.ts`, `SettingsTimetableSection.svelte.test.ts`, the navigation tests.
The demo build serves fictional fixtures (`lib/demo/routes/timetable.ts`).
