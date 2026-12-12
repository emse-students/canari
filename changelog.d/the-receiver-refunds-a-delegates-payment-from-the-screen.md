### Fixed - the association that took a delegate's payment can refund it from its delegation section

An approved child's purchase rows in the receiver's delegation section now carry the "Refund" button, behind the same right as every refund (`MANAGE_PAYOUT_ACCOUNT`) and only on a payment the receiver's own Business took; a new read, `GET /associations/:id/payment-delegation/children/:childId/refunds`, supplies the standings ([payments](docs/wiki/frontend/modules/payments.md#who-refunds-a-delegates-payment-the-account-that-took-it-owner-review-of-2967-2026-11-03)).
