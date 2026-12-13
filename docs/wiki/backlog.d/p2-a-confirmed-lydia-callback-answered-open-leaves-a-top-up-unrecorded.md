## P2 - a confirmed Lydia callback answered `open` leaves a top-up unrecorded or id-less (left from #2218, 2026-10-21)

target: 1.10.2

_2026-12-13: the crash window itself is CLOSED: the top-up's delivery row is an outbox row written in the settlement's transaction, sent under an advisory-lock claim by the settlement and by the sweep, and watched by the daily `[CERCLE_UNQUEUED]` line ([payments](../frontend/modules/payments.md))._

What is left, both from Lydia answering `open` to a callback that said confirmed (its state lagging its own callback):

- `readAndApplyRequestState` returns that stale `open`, so the callback skips `completePaidWithoutRequestId`, and an attempt the return had already settled without an id keeps a record with no id and no delivery row. The `[CERCLE_UNQUEUED]` line counts it; nothing completes it until Lydia's next callback.
- A confirmed callback answered `open` for an attempt nobody had settled leaves NO record at all. Core answers Lydia 200, so the callback is not retried. Only a later return read, or the buyer's next attempt, finds the payment.

**Owed:** the callback must not trust a stale `open` against its own verified `confirmed`: read again, or settle from the callback's evidence, with the id it carries ([payments](../frontend/modules/payments.md#a-product-checkout-is-a-row-one-per-attempt-2026-10-21)).

**What must NOT be done (reviewed 2026-12-13).** Settling the checkout from the callback while Lydia's state read says `open` lets a payout manager who knows the token they typed sign a confirm for an unpaid checkout and have a top-up, cotisation or ticket granted: the signature proves only who typed the key, never the payment (the rule stated in `apps/core-service/src/payment/webhook.controller.ts`). A first attempt at it (#4825) was reverted for that reason.

**The safe design.** Keep `open` unsettled. Store the callback as durable evidence on the attempt row ("a verified confirm arrived at T, with this request id"), and let the sweep re-read the attempt's own request at Lydia until Lydia answers paid (settle, with the id), or cancelled or expired (stop). The money is only ever recorded on Lydia's own answer; the callback only schedules the re-read. A test drives a callback answered `open`, then a sweep answered `paid`, and asserts one record with its id; a second drives a forged confirm that Lydia keeps answering `open` and asserts nothing is granted.
