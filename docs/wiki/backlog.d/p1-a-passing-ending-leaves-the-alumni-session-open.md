## P1 - a passing-computer ending leaves the Alumni (SAML) session open, so an Alumni account is answered silently to the next person

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

A passing ending signs out of MiConnect and of the school CAS
([visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)),
but not of the Alumni site (Alumnforce, the `alumni` SAML source). An account that signed in through
Alumni on a shared computer keeps an Alumnforce session after its passing ending, and the next person's
« Se connecter » -> « Mines Saint-Etienne Alumni » is answered by it (then stopped by the PIN gate).
Today the passing box only says so (`auth_visitor_alumni_hint`: close the browser).

What is known (2026-12-04): Alumnforce's metadata publishes `SingleLogoutService` (HTTP-Redirect,
`https://mines-saint-etienne.org/sso/saml/sloservice`); an anonymous GET of it redirects to the site's
home. authentik 2026.8's SAML source `SLOView` logs out locally and redirects to `slo_url` BARE (no
signed `LogoutRequest`), and the `alumni` source sets no `slo_url` (`30-sources.yaml`). Whether a bare
GET ends a live Alumnforce session is not known.

**To close it:** read, signed in to Alumnforce with a test Alumni account in a fresh profile, whether a
bare GET of the SLO endpoint ends that session (the site then asks for credentials). If it does, chain it
as the passing leave's last hop for an account whose sign-in came through Alumni (the leave then needs to
know the source: the CAS hop and this one both end on their own pages). If it does not, an SP-initiated
SAML `LogoutRequest` is owed, which authentik 2026.8 does not send.
