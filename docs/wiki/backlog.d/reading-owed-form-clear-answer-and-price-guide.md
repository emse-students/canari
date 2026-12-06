## P2 - Reading owed - clearing an optional answer, and pricing by answer in the form builder

target: 1.9.0

Built in [#4506](https://github.com/emse-students/canari/pull/4506) (owner, 2026-12-06), mechanism in
[forms](../frontend/modules/forms.md#an-optional-single-answer-can-be-cleared-and-a-price-by-answer-can-be-found-owner-2026-12-06).
Taken on the next alpha, on dev web and one phone, the day it is installed:

1. An optional single choice, ticked then cleared with "Effacer ma réponse", submits as unanswered and the total recomputes.
2. The clear link is absent on a required question.
3. "Ajouter un prix à une option" turns payment on and reveals the supplement column.
4. The "Prix pour ces choix" preview total equals what the respondent page charges for the same choices.

**Read 2026-12-06, `1.9.0-alpha.5`, dev web: items 1 to 4 PASS.** The phone half (the same four items on one phone) is still owed.
