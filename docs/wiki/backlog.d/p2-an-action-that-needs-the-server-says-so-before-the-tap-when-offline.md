## P2 - the admin screens still fail after the tap offline; they must say "needs a connection" before it (2026-11-30)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: the shared pre-flight shipped (`lib/utils/needsConnection.ts`, `<Button requiresServer>`, `ui/NeedsConnectionNote.svelte`, [offline](../offline.md) section 0) and is used by the form submit (payments, seats), the booking and block sheets, the call buttons and the group invite modal. What is left is the admin screens._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) row 37). An admin or moderator acting
on a stale copy is worse than not acting, so these are VERDICTS and cannot be queued: the rule (decision
12 of [owner-decisions-of-2026-11-30](../decisions/owner-decisions-of-2026-11-30.md)) is to say so UP FRONT.

**What remains**: put `requiresServer` on the action buttons of `routes/admin/*` (moderation, users,
platform, storage) and a `NeedsConnectionNote` in each screen's header, with a test per screen. No new
mechanism: the primitive exists. Also still raw: the forms resume-payment and the cotisation pay
buttons, if a reading shows them reachable offline.
