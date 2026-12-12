# Mail: "Tout selectionner" can select the whole folder or search, the Gmail pattern

Owner report, 2026-12-09: only 50 mails at a time could be selected. After "Tout selectionner" a slim
banner says the page is selected and offers "Selectionner toutes les conversations de <dossier>"; the
choice is a selection MODE, and the bulk actions run on the server in 200-id batches through the usual
`ConvActionRequest` (deterministic, progress shown, a failed batch reported and the rest continue, no
timer). Deleting or trashing asks the confirm dialog naming N. Deviation from the first sketch: N is
counted by walking the pages, because Zimbra reports no conversation total before the action.
Principle 1 (your messages are yours): a destructive whole-folder action is never one press.
Mechanism: [mail-client](../../mail-client.md#the-usual-tools-2026-12-08).
