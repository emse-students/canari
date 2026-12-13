## P2 - a confirmed Lydia callback answered `open` leaves a top-up unrecorded or id-less (left from #2218, 2026-10-21)

target: 1.10.2

_2026-12-13: the crash window itself is CLOSED: the top-up's delivery row is an outbox row written in the settlement's transaction, sent under an advisory-lock claim by the settlement and by the sweep, and watched by the daily `[CERCLE_UNQUEUED]` line ([payments](../frontend/modules/payments.md))._

What is left, both from Lydia answering `open` to a callback that said confirmed (its state lagging its own callback):

- `readAndApplyRequestState` returns that stale `open`, so the callback skips `completePaidWithoutRequestId`, and an attempt the return had already settled without an id keeps a record with no id and no delivery row. The `[CERCLE_UNQUEUED]` line counts it; nothing completes it until Lydia's next callback.
- A confirmed callback answered `open` for an attempt nobody had settled leaves NO record at all. Core answers Lydia 200, so the callback is not retried. Only a later return read, or the buyer's next attempt, finds the payment.

**Owed:** the callback must not trust a stale `open` against its own verified `confirmed`: read again, or settle from the callback's evidence, with the id it carries ([payments](../frontend/modules/payments.md#a-product-checkout-is-a-row-one-per-attempt-2026-10-21)).
