## P2 - Reading owed - "Tester l'envoi" in a form's preview, and the two form entries built in 1.8.2

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: a dev form fixture with the switch "Autoriser la modification de la reponse" ON, a respondent web seat
reading-procedure: Only editing an answer is left: as the respondent edit a number, a phone, an email and a choice with its comment and "Autre"; PASS = a bad value is refused with its worded message, a valid one is stored normalised, comment and Autre are kept and shown in the table and export.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

What is built, in three parts:

- **"Tester l'envoi"** (owner, 2026-11-17): a button in the preview that judges the answer as the send does and
  reports the total, sending, storing and announcing nothing; no marker row was built, the decision and
  what it leaves untested are in [forms](../frontend/modules/forms.md#tester-lenvoi-in-the-preview-owner-2026-11-17-built-2026-11-26).
- **Answer formats on a short text question** (owner, 2026-11-21): `number`, `phone`, `email`, one rule
  on the page and the server, a skipped optional answer stored as absent
  ([forms](../frontend/modules/forms.md#answer-formats-on-a-short-text-question-and-the-empty-answer-stored-as-absent-owner-2026-11-21-180)).
- **A free comment and "Autre : precisez"** on choice questions
  ([forms](../frontend/modules/forms.md#a-choice-questions-free-comment-and-its-autre-owner-2026-11-21-180)).

**Reading of 2026-11-27 on 1.8.3-alpha.1: the format half FAILED.** In the preview, a number above its maximum or
an invalid e-mail followed by "Tester l'envoi" showed nothing, while the real send was refused by the server. The
cause was the question card, which hid a format fault as soon as the question held an answer
(`questionError` in `forms/[id]/+page.svelte`); fixed by the pull request "the test send says a format fault on its
card", with vitest coverage. The reading stays owed on the next alpha, formats included.

**The reading that closes it, on a dev pre-release, with a real form**: open the preview of a draft with a
required question; press "Tester l'envoi" empty (the question is flagged, no report), fill it, press again (the
report names the total and says nothing was saved); change an answer (the report goes); check that no answer
and no bell notice exists afterwards. Then on the live form: fill a short question with a `number`, a `phone`
and an `email` format (a refusal is worded, a valid one is stored normalised and exported as a number), leave an
optional one empty (absent in the export), fill a choice question with its comment and its "Autre" (shown in
the responses table, searched, exported in its own column), and edit such an answer.

**Read on dev, `1.8.4-alpha.6`, web (2026-11-30, desktop browser, a draft with unpublished changes holding a required question, a `number` with a maximum of 10 and an `email`): the PREVIEW half PASSES, the live half is not read.** "Tester l'envoi" empty flagged the required question and drew no report; with it filled the report read "Test reussi ... Rien n'a ete enregistre et personne n'a ete prevenu"; changing an answer took the report away. A non-numeric answer ("attend un nombre"), a number above the maximum ("doit valoir au plus 10") and an invalid e-mail ("attend une adresse e-mail valide") each showed on THEIR question's card, the first fault only when several are wrong (the card is brought into view): the 1.8.3-alpha.1 FAIL is fixed. Afterwards the form held 0 answers and 0 submissions. **Left (live form):** the `phone` format, a valid value stored normalised and exported as a number, an optional answer left empty absent in the export, a choice question's comment and "Autre" (table, search, export), and editing such an answer.

**Live form read on dev, `1.8.4-alpha.6`, web (2026-11-30, the form created through the API as a fixture, answered by a second account in a browser): PASS except editing an answer.** A `phone` answer "abc" was refused with its own wording ("attend un numero de telephone") and "06 12 34 56 78" was accepted and stored trimmed as typed; a `number` was stored as "3" and is a NUMERIC cell in the Excel export; an optional question left empty has no key in the stored answer (an empty cell in the export); a required choice answered "Autre" with its text and a comment stored `<id>#other` and `<id>#comment`. The responses table reads "Autre: une idee" in the cell and finds the row on a word of the comment or of the "Autre" text (and none on an absent word); the comment shows in the detail panel as documented, and the Excel export carries it in its own column "Un choix - Commentaire". **Left:** editing such an answer (the form did not allow answer edits). The entry can be deleted once that is read.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev web, open a published form with a response and, as the owner of the answer, try to edit an answer (a `number`, a `phone` and an `email` question, and a choice question with its comment and 'Autre').
2. PASS: the edit is refused with a worded format message on a bad value and stored normalised on a valid one; the comment and 'Autre' text are kept and shown in the responses table, searched and exported in their own column.
3. If the form does not allow answer edits (as read on 2026-11-30), record the wiki page of forms as the rule and close the item by that statement.
