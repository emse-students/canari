### Added - a switch to refuse adding a Lydia cashier on a number Lydia already knows

With `LYDIA_CASHIER_PRECHECK=1` (off until Lydia's answer for an unknown number is read), a new cashier add first reads the number's rights on the association's Lydia Business and is refused, with nothing changed, when the number already holds any right or the read cannot be trusted; an add Canari sent and could not record can still be retried ([payments](docs/wiki/frontend/modules/payments.md#the-cashiers-enrolment-lot-3)).
