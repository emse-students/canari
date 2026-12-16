# The owner's answers of 2026-12-12: the refund notice on, the Lydia payer page in the app, no QR payment, the reaction banner rule, CanaQuiz after the stable

Charter principles 1 (your messages are yours), 3 (your attention is not for sale) and 7 (simplicity), [principes](../../../principes.md). One file for the day's answers, they were given together.

1. **The payer's refund notice is switched ON.** The success path of a refund is measured: production
   holds 4 refunds with status `confirmed` and outcome `refunded`, dated between 2026-11-24 and
   2026-12-03 (read-only count by the lead), so that owed item is closed. The written flip condition
   was checked from facts: lot 4 first shipped in `1.5.3`, and `minClientVersion` is `1.9.2` on
   production and `1.8.6` on dev, both above it. `LYDIA_REFUND_NOTIFICATIONS_ENABLED` is `true`, kept
   as the kill switch. Applied in [legacy-compatibility](../../legacy-compatibility.md), entry
   [the Lydia chantier](../../frontend/modules/payments.md).
2. **Lydia's payer page opens inside the app: YES, built in `1.10.2`.** Entry
   [lydia-payer-page-inside-the-app](../../backlog.d/forms-payments-and-shop.md#p2---lydias-payer-page-inside-the-app-not-in-the-system-browser-owners-question-2026-11-13), now P2.
3. **Payment by QR code is abandoned.** Not a priority, nothing exists in the repository; a new request
   would be a new decision.
4. **A reaction to my message, while the app is open: a banner if I am elsewhere in the app, nothing if
   I am already looking at that conversation** (the reaction shows under the message), as Messenger
   does. The code already behaves so for a live reaction (principle 3: a reaction never announces louder
   than a message would in the same place); recorded in
   [mobile](../../frontend/mobile.md#the-frame-trigger-of-a-reaction-2026-11-17).
5. **CanaQuiz slice 3 starts AFTER the `1.10.1` stable.**
