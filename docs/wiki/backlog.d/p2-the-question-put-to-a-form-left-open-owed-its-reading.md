## P2 - Reading owed - The question put to a form left open: built, owed its reading and its day-one count

target: 1.10.1
reading-bucket: C
reading-also: G
reading-when: now
reading-fixtures: dev fixture map (dev-environment.md): Club d'Echecs Fictif with Canari Test Beta (MANAGE_FORMS only, W2) and Canari Test Zeta (creator without the flag, W9); dev DB backdating (allowlist)
reading-procedure: Only what is left of the 2026-12-11 procedure: step 4, the read-only production claim count (bucket G, production, not taken from dev).

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

**What is built** ([forms](../frontend/modules/forms.md#the-question-put-to-a-form-left-open-owner-2026-11-21-migration-180)):
the closing date offered at publication, and the daily sweep that asks the owner and the `MANAGE_FORMS`
holders ONCE whether to close a form left open for 21 days (bell row `form_stale_open`, floor `1.8.0`,
migration 180). Decision of the owner, 2026-11-21; charter principle 3.

**The card and the bell row need a client >= 1.8.0** (floor `1.8.0`): they will not be seen on the 1.7.3
alphas, so this reading waits for the first 1.8.0 pre-release.

**Owed, on the first 1.8.0 pre-release (dev):** an open form with no answer for 21 days (backdate it on
dev, ids to the allowlist) is asked about at 09:30 Paris time the next day: each `MANAGE_FORMS` holder of
an association's form (the owner of a personal one; NOT an association creator without the flag)
gets ONE bell row, no push; the card on `/forms?responses=<id>` offers Fermer, Garder ouvert and
Fixer une date; each answer takes the card AND the bell row away; a second sweep asks nothing; a new answer
followed by 21 silent days asks once more. A fail is a second row, a push, or a row surviving its answer.
**On production, after the stable:** the first sweep should claim the 7 forms measured on 2026-11-21
(20 rows, 12 people, to be re-measured the day before).

**Read on dev, `1.8.4-alpha.6`, web (2026-11-30, a platform-admin test account in a desktop browser): PARTIAL, the card half PASSES.** A personal form backdated by the earlier sitting carried ONE bell row ("Canari demande si ce formulaire, toujours ouvert, doit etre ferme") and the card on `/forms` offering Fermer, Garder ouvert and Fixer une date. "Garder ouvert" took the card AND the bell row away at once, and both stayed gone after a reload. **Left:** Fermer and Fixer une date answered (a second form with the card was left untouched, its date picker not opened), that no push went (a browser reads none), the second sweep asking nothing, a new answer followed by 21 silent days asking once more, an association form (`MANAGE_FORMS` holder in, creator without the flag out), and the production claim after the stable.

**Second web sitting, dev `1.8.4-alpha.6` (2026-11-30): "Fixer une date" PASSES.** On an association form's card (read by a platform-admin account) "Fixer une date" offered a date field (default 21 dec. 23:59) and "Fixer la date": the card went, "Date de cloture enregistree" showed, and the form's closing date was stored. **Still left:** Fermer, the second sweep, the re-ask after a new answer and 21 silent days (these need a form backdated on the dev database and the 09:30 sweep, not taken here), a holder of `MANAGE_FORMS` who is not an administrator, and the production claim.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev, backdate an open association form with no answer to 22 days (a dev-only reversible write, ids to the allowlist), run the daily sweep (09:30 Paris) or its trigger, and read the bell of a `MANAGE_FORMS` holder who is not an administrator and of an association creator without the flag. PASS: the holder has ONE bell row, no push, the creator none.
2. Answer with Fermer on one card: PASS when the form closes and the card and the bell row both go. Run the sweep again: PASS when nothing new is asked.
3. Submit a new answer, backdate again to 21 silent days, sweep: PASS when it asks once more.
4. On production after the stable, read-only: the first sweep claimed the measured forms (re-measure the day before); record the count.

**Taken on dev, 2026-12-12.** Taken on dev: two forms backdated 22 days were asked once each to every MANAGE_FORMS holder (one bell row, no push key for the type), the creator without the flag got none, Close removed the card row, a second sweep asked 0, a new answer made the next sweep ask once more with the new askedAt. Verdicts: [device-readings-1-10-1-web-fixtures-2](../device-readings-1-10-1-web-fixtures-2.md).
