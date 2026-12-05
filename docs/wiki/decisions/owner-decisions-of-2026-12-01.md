## The owner's decisions of 2026-12-01: who is told about a payment queue

Recorded so no question answered here is asked again. Three notices about money waiting on someone,
each answered by the owner in a word; the rest is the lead's reading of those words, written down with
its reason. Charter principle 3, *your attention is not for sale* ([principes](../../principes.md)):
each notice leads to something its reader can act on, comes once, and leaves when the queue does.

1. **A payment landing over capacity: "Les deux, texte adapté"** (both sets are told, each in its own
   words).
   - **Who can refund** gets a notice that says to refund the payment (`form_paid_over_capacity_refund`).
     "Who can refund" = the members of the association whose Lydia Business TOOK the payment (the
     answer's `lydiaVendorToken`, the fact of [who refunds a delegate's payment](../frontend/modules/payments.md#who-refunds-a-delegates-payment-the-account-that-took-it-owner-review-of-2967-2026-11-03))
     whose OWN rights carry BOTH `MANAGE_PAYOUT_ACCOUNT` (the refund call) and `MANAGE_PRODUCTS` (the
     purchases section the refund button lives on), one row per person and payment. The row leaves
     once the answer is no longer owed a refund, or the association no longer holds that Business. A payout-only holder has no page to refund from,
     so is not told this notice (lead's reading, reversible).
   - **The form's managers** (the owner and the `MANAGE_FORMS` holders) keep the existing notice,
     reworded "un remboursement est dû, voyez avec la trésorerie", opening the form's responses.
   - **A person in both sets SEES the refund notice only** - the one they can act on. The managers'
     row is still written to every manager, carrying `meta.submissionId`, and a `1.8.5` build leaves
     it out when the refund row of the same payment is in the list (`supersededRows.ts`); an older
     build, which cannot draw the refund type, still shows the managers' row. Each person is pushed
     once (review of #4346: writing only the refund row left a treasurer on `1.8.4` an empty bell
     behind a push).
   - **#2228 stands**: no BDE super-admin, no global administrator as such; every notice opens a page
     its reader can open.
   - **Where the refund notice opens** (lead's reading): the taker's purchases (`achats`), or, for a
     delegate's payment (the taker is the RECEIVER of the form's association's delegation, not merely
     another holder of the Business), the receiver's delegation section. The receiver has no button to refund a
     delegate's payment yet (the API allows it, the screen does not show it), so that half is filed as
     [its own entry](../backlog.d/the-receiver-cannot-refund-a-delegates-payment-from-the-screen.md).

2. **A delegation request: "Oui, sobrement"** (yes, soberly).
   - One bell row per request (`delegation_requested`) to the RECEIVER association's `MANAGE_PRODUCTS`
     holders (their own rights), no push. It stays while the request is pending and leaves when it is
     accepted, refused, cancelled or moved to another receiver.
   - **A request's identity is a durable stamp** (`associations."paymentDelegationRequestedAt"`,
     migration 191): the same request sent again is not told twice; a request moved to another receiver
     is a new one.
   - **The requests already pending at the deploy are told, once** (lead's decision, the recommended
     option): by the daily 09:30 sweep, which claims each pending request whose stamp is NULL and tells
     it. Idempotent from durable state (the stamp), never from a clock; it also catches a request
     written by an older image during the rolling deploy. They are therefore told the first morning
     after the deploy, not at the deploy itself.

3. **Cash answers waiting: "Oui, sobrement"**.
   - At most ONE bell row per form per Paris day (`form_cash_pending`), to the form's managers (the set
     `managesForm` admits, minus the super-admins and global administrators, as for a form left open),
     saying cash answers wait - with NO number, which the row would freeze while the queue moves
     (review of #4346). No push per answer and no push at all: the bell's unread count is the badge.
   - "Once per day" is a durable per-form stamp (`forms."cashPendingToldAt"`, migration 191), claimed by
     a conditional `UPDATE` in the existing daily 09:30 sweep - never a timer. A form is told again only
     on a later Paris day AND when an answer ARRIVED in the queue since the last notice: the claim
     records the answers waiting (`forms."cashPendingToldIds"`), and an answer not among them is news.
     Never an answer's `updatedAt`, which the member's own cash reminder moves without anything
     arriving (review of #4346). A queue nothing arrived in is not announced every morning (lead's
     reading of "sobrement", reversible).
   - Only the latest row is drawn; it leaves when the queue is empty, the form is deleted or its
     association archived. An archived association's form is never told.

**Floor**: the three types are drawn from `1.8.5` (`PAYMENT_QUEUE_NOTICE_MIN_CLIENT_VERSION`). A refunder
who also manages the form and runs an older build is served the managers' row (item 1), so their push
never opens an empty bell. A refunder who does not manage the form and runs an older build sees no row
until they update; their push opens the notifications list.

How each is built: [forms](../frontend/modules/forms.md#the-managers-are-told-cash-waits-owner-2026-12-01-migration-191) and
[payments](../frontend/modules/payments.md#the-receiver-is-told-of-a-request-owner-2026-12-01-migration-191).

## The owner's decisions of 2026-12-01 - who a report is told to

Recorded so no question answered here is asked again. Asked after a BDE moderator saw a report about
a post of their BDE's spaces only as a badge, while the platform admins got a bell row and a push ([admin](../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)).

1. **A report is told to the regulators of its scope** (owner: *"Oui, ceux du périmètre"*). By bell AND
   push, to every account the moderation queue's own scope admits for it (`reportInBdeScopeSql`): the
   members holding `MODERATE` in the BDE whose spaces hold the content, or in the institution whose
   content it is. Cleared for all of them as soon as anyone handles the report.
2. **The platform admins stay told of every report** (owner: *"Oui, toujours"*), whatever scope covers it.
3. **A reported community NICKNAME is told to that community's moderators, the platform admins as
   recourse** (owner: *"Modérateurs, admins en recours"*). The community's members whose roles grant
   moderation, never the reported person nor whoever set the reported nickname (a moderator never
   judges their own case, as the community's list already rules); the platform admins are told ONLY
   when no moderator of the community can judge it. The global queue keeps listing it to the admins
   either way. The lead's readings, reversible: a reporter who is the community's only able moderator
   is told nothing and the admins neither (they can act); the community moderators get their OWN
   notice, `community_nickname_report` (floor `1.8.5`), which opens the notifications list and says to
   judge it from "Modifier les pseudos", since no route opens a community's panel; the admins' recourse
   is their ordinary `admin_report`; the community moderators' badge is NOT the moderation queue's,
   which they cannot open.

**How the notice is kept, and why it is coarse** (review of #4347, the lead, reversible). The
`admin_report` row is served while the report waits and its reader is a global admin or still holds
`MODERATE` somewhere - the SCOPE is not re-asked per row. The row exists only because the announce
chose its reader through the scope, and `/admin/moderation` applies the scope itself to every list and
act; re-asking the scope tree per bell row was a correlated scan of posts and comments on every bell
read. So revoking a grant clears the row only coarsely: a moderator who loses `MODERATE` everywhere
loses it, one whose scope merely shrinks keeps it until the report is handled. Accepted, because the
row carries no content - it says "a report waits" and opens a queue that no longer lists what is out of
reach. The community notice, a far smaller set, IS re-asked exactly (the community's grant, never their
own case). A notice covers a later report on the same subject only for the readers whose bells hold
it, per type (`reportAlreadyToldSql`): a community notice its moderator can no longer see never
absorbs the admins' recourse, and a moderator named since is told.

**Charter.** Principle 3 ([principes](../../principes.md), your attention is not for sale): a moderator
is told only of a report they can act on, once per reported subject, and the notice leaves every bell
the moment anyone handles it. Principle "chaque lieu se régule seul"
([moderation-authority](../moderation-authority.md#the-principle---chaque-lieu-se-regule-seul-owner-2026-11-15)):
the place's own regulators hear of it first.

**Amends** decision 13 of [2026-11-18](owner-decisions-of-2026-11-18.md#the-afternoon-after-the-stable)
(notices to the global admins only) for reports, and decision 6 of
[2026-11-15](../moderation-authority.md) (a reported nickname goes to its community's moderators: now
also by a notice). Built: `REPORT_REGULATORS_SQL` (`admin-queue-signal.service.ts`),
`AdminQueuesService.announceReport`, the `admin_report` and `community_nickname_report` bell gates
(`posts/bell-row-gates.ts`); proved in `bde-moderation.integration.spec.ts`.
