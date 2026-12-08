# The owner's decisions of 2026-12-08: a historical Lydia account counts towards the flux

Recorded so no question answered here is asked again. Charter principle 7, simplicity
([principes](../../principes.md)): one flux, one definition, no filter on which Business took a payment.

1. **Payments collected on an association's HISTORICAL Lydia account since the partnership was signed
   COUNT towards the contract's yearly flux target.** Lydia confirmed it to the owner on 2026-12-08.
   This SUPERSEDES the 2026-11-14 rule that excluded them. Every Lydia payment Canari issued and Lydia
   confirmed within the contract year counts, minus the refunds executed in the year, whichever Business
   took it. Mechanism and the fate of the `excluded` category:
   [lydia-contract-flux](../lydia-contract-flux.md#enrolled-or-historical-the-discriminator).
2. **The contract anniversary IS the start date.** The window stays the contract year from
   `lydia_contract_anniversary`: no new setting and no migration.
3. **The breakdown still shows the historical share**, per association, as information (already
   counted), so the admin can see where the flux comes from.
4. **Unchanged:** a payment no row ties to a Business is counted nowhere and logged at ERROR.
   Migration 168's ledger and the enrolment are untouched.

The contract itself stays confidential: no value of it is written in this repository.
