## P2 - Forms, Lydia payments and the shop

target: 1.11.0

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### A file question on a PUBLIC form needs an abuse design first (asked by the user 2026-10-15, re-read 2026-11-11)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Limits decided by the owner, 2026-11-19:** a guest attaches ONE file of at most 5 MB per answer; a limit
per address, a global quota, and a purge within 24 h of any file never linked to a submitted answer
(principle 7 of the [charter](../../principes.md)). **No scan** (owner, same day): the accepted types are images and PDF only, and the server never opens
or parses a guest's file ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

The user asks for it; #1908 refuses a file question on a public or anonymous form, and `main` still
does (`assertFileQuestionConfigValid`, `forms.service.ts`). A guest has no account, so nothing bounds
what it uploads. Before any code, a design in [public-paid-forms-chantier](../public-paid-forms-chantier.md):
a limit per address or per token, a size cap, a global quota, a scan, and an anonymous upload path
with its own purge of files never linked to an answer. Nothing in the repository holds that design yet.

### The shop screens - decided by the user on 2026-10-26: built, what is left (audited 2026-11-19)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Built** since the first real Cercle top-up (2026-10-26): one membership card with its tiers inside it
(`MembershipCard.svelte`, #2546); the rise priced by the admin's preferential price, with the server
refusing a lower or equal tier and exposing `viewerTierRelation` and `viewerDueCents` so the client never
recomputes money (`products.service.ts`, `viewerPrice.ts`, #2591); a top-up chosen from quick amounts plus
"other amount" on an in-app keypad (`AmountPicker.svelte`); locale prices; the purchase-aware return banner
(#2546, #3482); the Achats rework with a fill-in sentence for a rise (`TierRiseEditor.svelte`), and the tier's
`variantKey` no longer editable (`EditCotisationsTab.svelte`); the association creation form derives its slug
from the name. Decisions kept for reference: no maximum top-up, no Cercle balance on the card (it needs a
route on the Cercle's host), product names shown to people are never the technical ones, and **a technical
id is never shown, typed or edited by a person**. The Lydia card page is Lydia's.

**Left, found by no reading:** (1) one reading of the whole shop (`/shop`, the association page,
`ProductPurchaseButton`) on a phone with the tokens and the payment apps as the visual reference - none is
recorded in [device-verification](../device-verification.md); (2) the sweep of every screen for a
technical id shown or typed, never run as a sweep (the association page title was its first target); the
follow-ups of the keypad and the money formatter shipped.
Mechanism: [payments](../frontend/modules/payments.md).

### P2 - Lydia's payer page inside the app, not in the system browser (owner's question, 2026-11-13)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

The owner asked whether a payment could stay inside Canari. Today "Payer" hands Lydia's payer page to the system browser (`navigateExternal`, the opener plugin), and the payer comes back by hand ([forms](../frontend/modules/forms.md#the-native-payers-return-read-on-resume-and-an-https-return-on-android-2026-11-13)).

- **An app switch cannot be removed for a Lydia-account payment**: Lydia's page asks the payer to confirm in a Lydia-compatible app (Lydia / Sumeria), so the payer leaves Canari for that app whatever shows the page.
- **What an in-app browser would give**: Android Custom Tabs / iOS `SFSafariViewController` keep Lydia's page, and its card option, on top of Canari, with a native close that lands back on the form - the card payment would then never leave the app, and the return URL would come back to the app that opened the tab.
- **What it would take**: a Tauri plugin opening a Custom Tab / `SFSafariViewController` (none is used today; a community plugin or a small native one of ours, Kotlin + Swift), a call site in `navigateExternal`'s place for the three checkouts (form, public form, shop), and a phone reading on both platforms of a card payment and a Lydia-app payment through it. The read-on-resume of 2026-11-13 stays: it is what tells the payer where the payment stands whatever brought them back.
- **Decided YES (owner, 2026-12-12): build it in 1.10.2**, raised from P3 to P2 ([decision](../decisions/2026-12-12/the-owner-answers-of-2026-12-12.md)). **Built (2026-12-12)**, see [forms](../frontend/modules/forms.md#lydias-payer-page-opens-inside-the-app-2026-12-12): Custom Tab on Android, `SFSafariViewController` on iOS, one plugin. **What stays open: the phone reading on both platforms** (a card payment and a Lydia-app payment through it, the iOS sheet's Done and its closing on the payment's return); delete this entry when it is taken.

### P2 - a confirmed Lydia callback answered `open` leaves a top-up unrecorded or id-less (left from #2218, 2026-10-21)


_2026-12-13: the crash window itself is CLOSED: the top-up's delivery row is an outbox row written in the settlement's transaction, sent under an advisory-lock claim by the settlement and by the sweep, and watched by the daily `[CERCLE_UNQUEUED]` line ([payments](../frontend/modules/payments.md))._

What is left, both from Lydia answering `open` to a callback that said confirmed (its state lagging its own callback):

- `readAndApplyRequestState` returns that stale `open`, so the callback skips `completePaidWithoutRequestId`, and an attempt the return had already settled without an id keeps a record with no id and no delivery row. The `[CERCLE_UNQUEUED]` line counts it; nothing completes it until Lydia's next callback.
- A confirmed callback answered `open` for an attempt nobody had settled leaves NO record at all. Core answers Lydia 200, so the callback is not retried. Only a later return read, or the buyer's next attempt, finds the payment.

**Owed:** the callback must not trust a stale `open` against its own verified `confirmed`: read again, or settle from the callback's evidence, with the id it carries ([payments](../frontend/modules/payments.md#a-product-checkout-is-a-row-one-per-attempt-2026-10-21)).

**What must NOT be done (reviewed 2026-12-13).** Settling the checkout from the callback while Lydia's state read says `open` lets a payout manager who knows the token they typed sign a confirm for an unpaid checkout and have a top-up, cotisation or ticket granted: the signature proves only who typed the key, never the payment (the rule stated in `apps/core-service/src/payment/webhook.controller.ts`). A first attempt at it (#4825) was reverted for that reason.

**The safe design.** Keep `open` unsettled. Store the callback as durable evidence on the attempt row ("a verified confirm arrived at T, with this request id"), and let the sweep re-read the attempt's own request at Lydia until Lydia answers paid (settle, with the id), or cancelled or expired (stop). The money is only ever recorded on Lydia's own answer; the callback only schedules the re-read. A test drives a callback answered `open`, then a sweep answered `paid`, and asserts one record with its id; a second drives a forged confirm that Lydia keeps answering `open` and asserts nothing is granted.

### P2 - a Lydia cashier add binds the person and not the number, and overwrites a number Lydia already knows


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

Found by the adversarial review of the 1.7.1 flip of the cashier gate
([payments](../frontend/modules/payments.md#the-cashiers-enrolment-lot-3)). No direct exploit: every
add, role change and number change is authorised (`MANAGE_PAYOUT_ACCOUNT` on the URL's association),
claimed under one lock, and confirmed only by an exact `business/getpermission` read-back. What the
gate kept dark is that, until 1.7.1, no Tresorier or Vendeur could exist. Its first finding - a member
who leaves kept the row and Lydia's rights - is BUILT with the flip
([payments](../frontend/modules/payments.md#the-cashiers-enrolment-lot-3), "A membership that ends").

1. **The member check names the person, not the number.** A payout manager picks a member and
   types any number; the cashier notice (`LYDIA_CASHIER_NOTIFICATIONS_ENABLED`) is ON since 2026-11-20 (floor `1.7.0`),
   so the member whose name is used is told in the app (its reading is owed) as well as by Lydia's SMS to the number. The audit line names
   the member and the manager. The notice flip
   closes it once read.
2. **An add never reads the number first.** `business/addcashier` REPLACES the rights of a number Lydia
   already lists (a co-manager added in the Lydia console, unknown to Canari): adding it as Vendeur
   would leave it `access_collect` only, recorded CONFIRMED. The fix is a `getpermission` read before
   an add, refusing a number that holds any right with a typed 409 - **blocked on a control
   measurement**. Measured on dev against homologation (2026-11-18, read-only): `getpermission` for
   two never-added numbers answers HTTP 200 `{"status":"error","code":"1","message":"Parametre
   manquant"}` - not `error: "0"` with every right at 0, so the fail-closed parser would refuse every
   add. Whether a KNOWN number on the same Business answers differently could not be measured: the dev
   estate holds no cashier row. Owed: the same read for a number Lydia lists on that Business (add a
   fictional number on homologation, read, remove); the read-before-add then treats exactly the
   never-added answer as "unknown to Lydia" and anything else unreadable as a refusal.
3. **An add whose record is refused after Lydia answered** (`LYDIA_CASHIER_CLAIM_LOST`,
   `LYDIA_BUSINESS_CHANGED`, a lost race on the one-live-row index) leaves rights at Lydia with no row
   and no "Retirer"; logged at ERROR. Recovery: re-add the same member and number (the add replaces,
   the record then exists), then remove.
4. **An account erasure deletes the row even when Lydia did not confirm the removal.**
   `revokeBeforeErasure` asks core for each number and logs an unconfirmed one at ERROR, but the
   erasure then deletes the person's rows, so the card cannot show the flag and no trigger asks again.
   Keeping the row needs a decision the code cannot take: the unique index
   `lydia_cashiers_one_live_member` forbids a placeholder `userId`, so the row would need a nullable
   `userId` (a migration) and the erasure would keep a sealed phone of an erased person until the
   removal is confirmed - a retention question for the register. Found by the second review of the
   flip (2026-11-18).
5. **No report names a departure debt nobody opens.** The debt is paid on a departure, on a card read
   and on a claim release; an association whose managers never open the payments card after a failed
   removal keeps a flagged row only its ERROR line names. A report (a daily count of flagged and
   departed rows per association, on the platform admins' existing report) would close it.
6. **The delete and unlink refusal has no way out when Lydia can never confirm.** A Business closed
   or blocked at Lydia, a revoked key, a seal that no longer opens, or an erased Responsable (no
   Responsable left: every removal is `LYDIA_CASHIER_NO_RESPONSABLE`) keeps the owed rows live and
   flagged, so `LYDIA_CASHIERS_LIVE` refuses both forever. Recommended (third review, 2026-11-18): a
   global admin proceeds past it when every owed number is already flagged NOT confirmed - the
   durable proof the verified path was tried - with one `[AUDIT]` ERROR per number left at Lydia.
7. **A departed Responsable has no in-app successor.** The card says "a new Responsable is needed,
   contact a platform administrator", but a platform administrator cannot set another person as
   Responsable on the same Business (`LYDIA_RESPONSABLE_ALREADY_SET`). Either an admin "replace the
   Responsable" step (add the new holder, then remove the old number through the verified path), or
   refusing a Responsable's own departure while their number is live. **Decided by the owner,
   2026-11-19: the departure is REFUSED while the person is Responsable** - *"il doit d'abord passer
   la main lui-même. C'est pour ça qu'il est important de pouvoir gérer les caissiers sur Canari"*: the
   Responsable hands over to another member through the cashier screens first (that hand-over step is
   owed if the screens cannot do it yet), and only then may leave ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).
   **Built 2026-11-20, behind its own switch, OFF**: "Transférer le rôle", the hand-over (add the heir
   with the 13 rights, record, remove the old number through the verified removal) and the departure
   refusal `LYDIA_RESPONSABLE_MUST_HAND_OVER` (a platform admin may remove a Responsable anyway after a
   typed confirmation; heirs hold `MANAGE_PAYOUT_ACCOUNT`; a cashier is promoted in one step - owner,
   2026-11-20) ([payments](../frontend/modules/payments.md#handing-the-responsable-over-owner-2026-11-19)).
   Items 4 and 6 stand: an erased Responsable's current number stays live at Lydia under no row. It flips
   after [homologation](../device-verification.md#the-readings-of-2026-11-23-180-alpha4-mi-9t-the-live-sheets-camera-sentence-the-switch-the-bell-the-mute-the-group-creation-log);
   the owner's production trial is a closed reading ([closed readings](../device-verification.md#readings-closed-on-2026-11-23---no-hand-can-take-them)).
8. **The claim fence is a clock.** social waits 30 s for core's removal and then records it NOT
   confirmed and releases the claim; core bounds its three Lydia calls to 24 s, but an axios timeout is
   per socket idle, not a total deadline. A late `removecashier` landing after a re-add of the same
   number would leave Lydia at 0 rights with the row confirmed - access lost, never gained. The fix is
   a fence at core (the claim token re-checked with social before `removecashier`), or keeping the
   claim on an unanswered removal as an unknown add does.

The second review (2026-11-18) also asked, and 1.7.1 does: a departure re-checks membership under its
claim, a busy claim is paid at its release, a refused or unanswered removal is flagged on the card,
core's removal answers within social's wait, and the delete and the unlink are refused while a number
is owed or a cashier step is in flight ([payments](../frontend/modules/payments.md#the-cashiers-enrolment-lot-3)).

Also done in 1.7.1 from the same review: a French number keeping its trunk 0 (`+330...`) is refused by
every server check and rewritten by the client, so one line has one spelling for the one-number-one-row
check; the unconfirmed-cashier wording says "remove it, then add it again" instead of a retry that does
not exist.

### P2 - forms: the gaps associations hit that the priced grid did not close (audit of 2026-11-06, section 5 from G-DUP down)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

The audit's defects and its decided priced grid (`product_grid`, WP-G0..G5) shipped from `1.6.6` on.
What it ranked AFTER them is not built, in the recommended order: **G-DUP** duplicate a whole form
(BUILT, owner 2026-11-30, target 1.8.5: [forms](../frontend/modules/forms.md#duplicating-a-form-g-dup-owner-2026-11-30); read on dev 2026-12-02 ([sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha3-seats-on-dev-and-read-only-production)); the editor already duplicates a question), **G-EXPORT** accounting
columns, **G-QUOTA** per option (shares the seat lock), **G-RESULTS** a managers-only summary (BUILT, owner 2026-11-21, target 1.8.0; read on dev as a manager 2026-11-30, 1.8.4-alpha.6), then
**G-WAITLIST** and **G-SEATS** designed together (both change what a seat is), then the rest. G-EDIT
is closed (won't do) and G-STOCK is "not now" (owner, 2026-11-06); the owner's answers Q1-Q8 are in
section 8. G-VALID (answer formats) moved to [its own entry](../frontend/modules/forms.md#answer-formats-on-a-short-text-question-and-the-empty-answer-stored-as-absent-owner-2026-11-21-180), owner 2026-11-21.

Impact, effort, files, migration and risk of each, and the benchmark behind them:
[forms capability audit, section 5](../forms-capability-audit-2026-11-06.md#5-the-other-gaps-ranked).

### P3 - an anonymous form's answer, copied to its sender through the conversation with oneself


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

An anonymous form's answer is shown back to nobody: the server keeps no link between the account and
the answer (principle 1), and the owner refused a device-only copy on 2026-11-21 ("Attendre la
discussion"): the copy is to travel to the member's own devices through the planned MLS conversation
with oneself, end-to-end encrypted. Until then the fill page says "Vous avez déjà répondu"
([forms](../frontend/modules/forms.md#a-respondent-sees-their-own-answer-owner-2026-11-21)). Unblocked: the conversation with oneself ("Mes notes") shipped in 1.8.2; this is still not built (`ownAnswers.ts` and [forms](../frontend/modules/forms.md#a-respondent-sees-their-own-answer-owner-2026-11-21) say planned). The submit is to post the answer there, and the fill page to read
it back. A guest on a public form has no account and no conversation: out of scope.
