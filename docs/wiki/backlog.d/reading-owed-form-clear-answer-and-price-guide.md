## P2 - Reading owed - Clearing an optional answer, and pricing by answer in the form builder

target: 1.10.1
reading-bucket: I
reading-when: now
reading-fixtures: a dev form editor account and a respondent account
reading-procedure: Emulator PARTIAL 2026-12-12 ([emulator page](../device-readings-1-10-1-emulator.md)): item 3 first half PASS. Left, on the emulator: the supplement column, items 1, 2 and 4 on a published form with a respondent (optional single choice ticked then cleared submits as unanswered and the total recomputes; no clear link on a required question; the price-for-these-choices preview equals the charge).

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone half is dropped (the form builder is a web screen)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built in [#4506](https://github.com/emse-students/canari/pull/4506) (owner, 2026-12-06), mechanism in
[forms](../frontend/modules/forms.md#an-optional-single-answer-can-be-cleared-and-a-price-by-answer-can-be-found-owner-2026-12-06).
Taken on the next alpha, on dev web and one phone, the day it is installed:

1. An optional single choice, ticked then cleared with "Effacer ma réponse", submits as unanswered and the total recomputes.
2. The clear link is absent on a required question.
3. "Ajouter un prix à une option" turns payment on and reveals the supplement column.
4. The "Prix pour ces choix" preview total equals what the respondent page charges for the same choices.

**Still owed (LEAD):** the same four items on one phone (Mi 9T or iPhone 12), the "Prix pour ces choix" preview total included. Items 1 to 4 read PASS on dev web, `1.9.0-alpha.5` (2026-12-06).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T (adb install of the current alpha), dev form builder and respondent page: an optional single choice, ticked then cleared with "Effacer ma reponse". PASS: it submits as unanswered and the total recomputes.
2. The clear link is absent on a required question.
3. "Ajouter un prix a une option" turns payment on and reveals the supplement column; PASS.
4. "Prix pour ces choix" preview total equals what the respondent page charges for the same choices. Repeat 1 to 4 on the iPhone 12; PASS the same.
