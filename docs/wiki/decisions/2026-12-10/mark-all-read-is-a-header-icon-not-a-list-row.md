# "Tout marquer comme lu" is a header icon, never a list row

Owner, 2026-12-10: the full-width row under the search field was "un poil gros", and it appeared with every new unread message, pushing the list down (a layout shift). Reversible (lead's decision).

- The action leaves the list flow. It is an icon button (`CheckCheck`) in the sidebar header, same box and skin as the "+" (`ui-icon-button`, round, `bg-cn-surface`), label and tooltip from the existing `chat_mark_all_read` message.
- **Always rendered, disabled while nothing is unread** (not reserved-and-hidden): a hidden reserved slot leaves a blank gap in the row and an action that appears from nothing is itself a change; a dimmed icon that wakes up is stable, discoverable, and costs no extra rule. Its presence and size never change, so nothing around it can move. Absent only before the session (no handler).
- Same on Communautes: the icon sits in the community header beside the settings cog.
- Principles: 3 (attention) and 7 (simplicity); no receipt is sent (principle 1), unchanged.
- Not touched: Mail's own "Tout marquer comme lu" (`mail_mark_all_read`, a different surface with its own conditions).

Mechanism: [chat](../../frontend/modules/chat.md#mark-all-as-read-on-the-discussions-and-communities-lists-owner-2026-12-09).
