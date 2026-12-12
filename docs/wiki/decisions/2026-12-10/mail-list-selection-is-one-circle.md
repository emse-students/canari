# The mail list's selection mode swaps the avatar for ONE circle

Owner, 2026-12-10: the old selection (faded photos, a grey check over a face, a black check when selected) was too weak, and opacity on photos is unwanted.

- In selection mode the avatar area (a single face OR the two-face stack of a thread) is REPLACED by one circle the size of a single avatar: empty with the grey border token while selectable, filled accent with a white check once selected. The selected row also takes the light accent background.
- No opacity on a photo anywhere, and never a check drawn over a face. The stack is swapped for the same single circle, so every row lines up.
- Gestures unchanged: a tap on the avatar toggles, Shift-click the range, a long press enters selection. On desktop a hover shows the empty circle in place of the faces.
- Outside selection the two-face stack is symmetric and both photos are clipped round.

Mechanism: [mail-client](../../mail-client.md#a-rows-names-and-faces-owner-2026-12-09), `MailRow.svelte`.
