### Fixed - a payment retry keeps its seat while the old request is cancelled

A retry of a card answer now claims its row before cancelling the old Lydia request, so a success page left open in another tab (or Lydia's cancel callback) can no longer release the seat to another payer on a single-seat form. See [forms](docs/wiki/frontend/modules/forms.md).
