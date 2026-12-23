# The platform admin page is a hub of sections (2026-12-23)

**Charter**: principle 7 (simplicity), principle 1 for the Lydia and signalling rows (the admin reads state,
never a key or a dossier), [principes](../../../principes.md). Owner decisions, recorded so they are not asked again.
The design and the inventory are in [admin-platform-redesign](../../frontend/admin-platform-redesign.md).

Asked four questions on 2026-12-23, the owner took the recommended option each time:

1. **Layout A.** `/admin/platform` is a hub of rows, one route per section (`/admin/platform/<section>`),
   each section saving only its own fields. Tabs and a collapsed single page are refused.
2. **A rollout switch is removed one release after its value has been final for a full stable.** Only
   calls, lives, mail and payments stay, as kill switches. The removal is per switch, in a later pull request:
   the redesign removes none.
3. **One "Paiements" row** holding the provider, the Lydia contract and the Lydia credentials screen.
4. **One sentence of consequence** before maintenance on, raising the minimum version, payments off, calls or
   lives off, and shortening a retention. Everything else saves at once, the settings journal is the undo.

**Extended by review the same day** (same pattern, same sentence style): turning group calls, live replays or mail off also asks, as each is a user-facing outage like calls off.
