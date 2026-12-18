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
5. **The server keeps no course.** It fetches on demand; the device keeps its last read for instant and
   offline display and re-reads at every opening. No refresh button.
6. **Views.** Desktop: Semaine (default), Mois (classic grid), Liste. Phone: Jour (default) and Liste.
   "Mes liens" shows or hides each link, remembered.
7. **Details only when provided**: room, description and teacher are never invented.
8. **SSRF is P1**: https only, private/loopback/link-local/metadata refused after DNS resolution and on
   redirects, timeout, size cap, content-type check, per-user rate limit, bounded parser.
9. **Secret: reuse** `LYDIA_KEY_ENCRYPTION_SECRET` (purpose `timetable-link`) rather than a new one; a
   dedicated secret is an owner gesture if the rotation coupling is not wanted.
10. **Migration 232**, additive.
