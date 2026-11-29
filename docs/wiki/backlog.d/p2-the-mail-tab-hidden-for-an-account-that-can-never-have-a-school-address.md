## P2 - The mail tab is hidden for an account that can NEVER have a school address (non-CAS, Alumni-created), not offered "Activer le mail" (lead, 2026-11-29)

target: 1.8.5

**Decided (lead, reversible, 2026-11-29; review of #4211):** during the rollout, an account that
can never hold a school address does not see the Mail tab. "Activer le mail" re-runs the MiConnect
sign-in to fetch the `school_mail` claim, and for such an account that sign-in can only come back
empty, so the button is a dead end.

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
