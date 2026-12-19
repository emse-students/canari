# Calendrier: the user's timetable from ICS links (owner, 2026-12-18)

Charter principles 1 (your messages are yours - here, your data stays yours), 3 (your attention is not for
sale) and 7 (simplicity). Mechanism: [timetable](../../timetable.md).

1. **Separate section, separate from the Agenda.** "Calendrier" shows only the user's own timetable; the
   associations' Agenda (`/calendar`) is untouched.
2. **Per-user activation, like Mail.** The navigation entry is visible only once switched on.
3. **Any ICS link, several per user**, each with a name and a colour. The EMSE portal timetable comes first
   with a help text (Promethee portal, left menu "Abonnement Ical", copy the personal link, paste it in
   Canari > Reglages > Calendrier); the help warns that the link is personal. The host `portail.emse.fr` is
   recognised and the name "Emploi du temps EMSE" prefilled. `webcal://` is rewritten to https.
4. **Links are stored encrypted** server-side and follow the account; never logged in full.
5. **The server relays, the device parses (lead, 2026-12-18, after the deep review of the first push).**
   The first version parsed on the server; the review found four ways a hostile file could stall or exhaust
   the shared service (a series walked from its first day, RDATE bypassing the occurrence cap, a quadratic
   regex, an unbounded zone cache). Parsing a stranger's file belongs where its cost lands on the person
   who chose the file: the server is now a constrained fetch relay (SSRF guard, size cap, content-type and
   VCALENDAR checks) that answers the raw bytes and keeps nothing, and the device parses and expands for
   the window it shows, under a deterministic work budget. Considered and kept: the server cannot be asked
   to cap a parse, because every cap there is a share of everyone's CPU.
6. **The server keeps no course.** *(Amended 2026-12-19: the member's personal layer is kept encrypted on the devices and synced through "Mes notes", still nothing on the server: [decision](../2026-12-19/calendrier-personal-layer-in-mes-notes.md).)* No cache, no event table. The device keeps its last parsed read for
   instant and offline display and re-reads at every opening. No refresh button.
7. **Views.** Desktop: Semaine (default), Mois (classic grid), Liste. Phone: Jour (default) and Liste.
   "Mes liens" shows or hides each link, remembered.
8. **Details only when provided**: room, description and teacher are never invented.
9. **SSRF is P1**: https only, private and special-use ranges refused after DNS resolution and on
   redirects, one deadline including DNS, size cap, content-type check, per-user rate limit, a global
   per-host cap, one identical refusal for "private" and "does not resolve".
10. **A DEDICATED secret** (owner, 2026-12-18, preferred to reusing the Lydia one): `TIMETABLE_KEY_ENCRYPTION_SECRET`,
    one value per estate, so rotating one never touches the other.
11. **Migration 232**, additive.
