## P2 - The mail tab is hidden for an account that can NEVER have a school address (non-CAS, Alumni-created), not offered a sign-in the relay will refuse (lead, 2026-11-29)

target: 1.9.1

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Decided (lead, reversible, 2026-11-29; review of #4211):** during the rollout, an account that
can never hold a school address does not see the Mail tab. Since #4279 the tab's sign-in is an
address and a password (owner, 2026-11-29): such an account can type a school address, but the relay
admits on the Canari account's class, which stays NULL for it, so every sign-in ends in a 4005 and the
MiConnect link it then offers can only come back empty - a dead end either way.

**Why it is not built in lot 3:** the client cannot tell "never" from "not yet known". The device
holds the claim's address or nothing ([eligibility](../mail-client-transport.md#eligibility)), and
`users."mailClass"` is NULL in both cases: an existing account not yet signed in again, and an
account whose sign-in WAS granted `school_mail` but carried no claim. Lot 3 therefore shows the tab
on "unknown" (`mailTabVisible`, `frontend/src/lib/mail/mailClient.svelte.ts`).

**What closes it:**
- core-service records the third state when a sign-in GRANTED the scope returns no claim
  (`auth.controller.ts`, where `schoolMailGranted` is read). This is a column or a value distinct
  from NULL, never inferred from NULL.
- It hands that state to the client.
- `mailTabVisible` hides the tab on it.
- A test sits on each side, and [mail-client D10](../mail-client.md#the-decisions) gets its line.
