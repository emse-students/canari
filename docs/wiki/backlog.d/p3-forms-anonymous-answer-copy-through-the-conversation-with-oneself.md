## P3 - an anonymous form's answer, copied to its sender through the conversation with oneself

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

An anonymous form's answer is shown back to nobody: the server keeps no link between the account and
the answer (principle 1), and the owner refused a device-only copy on 2026-11-21 ("Attendre la
discussion"): the copy is to travel to the member's own devices through the planned MLS conversation
with oneself, end-to-end encrypted. Until then the fill page says "Vous avez déjà répondu"
([forms](../frontend/modules/forms.md#a-respondent-sees-their-own-answer-owner-2026-11-21)). Unblocked: the conversation with oneself ("Mes notes") shipped in 1.8.2; this is still not built (`ownAnswers.ts` and [forms](../frontend/modules/forms.md#a-respondent-sees-their-own-answer-owner-2026-11-21) say planned). The submit is to post the answer there, and the fill page to read
it back. A guest on a public form has no account and no conversation: out of scope.
