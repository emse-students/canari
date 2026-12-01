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
