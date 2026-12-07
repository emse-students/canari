## P1 - the Alumni session stays open after a passing leave: the leave does not know which source the sign-in came through

target: 1.9.1

Owner, 2026-12-07 ([decisions](../decisions/owner-decisions-of-2026-12-07.md)): the reading "a bare GET of
Alumnforce's SLO endpoint ends the session" is counted PASSED, so the hop is wanted. It is NOT built,
for a reason found while building it:

- A hop to a provider that never returns can only be the LAST one. The leave already ends on the school
  CAS logout (`passingLeave.ts`), which does not follow a `service` return, so an Alumni hop and the CAS
  hop exclude each other: the final hop must be chosen by the source of THIS sign-in.
- Nothing on the client says which source that was. The id_token carries `iss`, `sub`, `aud` and times
  only; `alumni_linked` says the account HOLDS the Alumni link (a CAS student who linked it signs in
  through the CAS, so the CAS must stay the hop for them); authentik's `slo_url` on the `alumni` source
  (`30-sources.yaml`, `slo_url: ""`) is only reached by a request to `/source/saml/alumni/slo/` from a
  live authentik session, and the leave ends that session first.
- A fallback (guess from the link, or from the username prefix) would be wrong for the accounts it
  matters for, and the leave must not learn it by failing.

**To build:** a per-sign-in discriminator stated where it is KNOWN - authentik, in the Alumni source's
own authentication flow (`miconnect-alumni-authentication`, which runs for every Alumni sign-in and no
other) or in the login event of the session - carried as a claim of the userinfo to core-service, handed
to the client with the session, and written into the owed marker by `owePassingLeave` BEFORE the reset
erases the profile. The leave then ends on `https://mines-saint-etienne.org/sso/saml/sloservice` instead
of the CAS logout for such a sign-in. `auth_visitor_alumni_hint` goes when that ships. The claim reaches
the register (M1) and the privacy policy like `alumni_linked` did. Needs a dev reading of the claim
on both sources first (authentik's session internals are not pinned anywhere in this repository).
Mechanism of the leave: [visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04).
