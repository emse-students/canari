## Reading owed - every sign-in path on authentik 2026.11 (dev first, Alumni on production)

target: 1.9.0

**Built** (2026-12-05): MiConnect's pin moved from authentik `2026.8.6` to `2026.11.0`, the scripts and
tests adapted, the release taught to refuse an upgrade that would find no base URL
([authentik](../infrastructure/authentik.md#authentik-202611-2026-12-05-what-changed-the-rollout-the-way-back)).
The blueprints and their flows are proven on 2026.11 by `MiConnect blueprints (fresh)` and
`(upgraded)`; what no test reaches is a real browser through the real hosts.

**The readings that close it**, the day the pre-release that carries the pin is installed (the test
MiConnect upgraded by it, dev pointing at it):

1. **Canari web on dev**: sign in through the CAS, sign out, sign in again.
2. **Sky, MiGallery and Le Cercle**: one sign-in each through MiConnect (the handoff from Canari, and
   the direct sign-in on the site).
3. **The passing leave**: a passing sign-in on dev ended from Canari reaches the CAS's logout with no
   page on the way ([visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)).
4. **The Alumni SAML path, on production after the stable** (dev holds no Alumnforce trust): one
   Alumni sign-in, and `docker logs miconnect-server-1` free of `Assertion audience does not match
   source entity ID` - 2026.11 newly checks the assertion's audience against the source's entity ID,
   which was never measured. A failure there is a fix forward (the source's `issuer`, a blueprint),
   since the way back is a restore that loses every write since the upgrade.
5. **The morning preflight on the new pin** passed on both stacks before the release (it now refuses
   an upgrade to 2026.11 with no base URL source).
