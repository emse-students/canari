# Identity sources: what the CAS and the Alumni SSO send, and what MiConnect keeps

MiConnect (authentik) holds no passwords. A person signs in through one of two upstream identity providers (authentik **sources**); MiConnect builds its own account from what the source sent and hands its own claims to the applications. Attribute and claim names and shapes were measured on production (never the values). Configuration and flows: [authentik](authentik.md); profile model: [profiles-and-access](../profiles-and-access.md).

```
  "Eleve ou personnel" (CAS, OIDC)  --\                              /--> Canari, Sky, MiGallery, Le Cercle,
                      >-- MiConnect account -------<      MinoWiki, the Reseau console
  Alumnforce (SAML) --/   (username, name, e-mail,  \--> their own claims (below), never the
                           attributes.profile, ...)       raw source data
```

## The CAS (`cas-emse`, OpenID Connect)

**Who**: students and school staff with a working school account (it disappears when the person leaves). **Protocol**: OIDC authorization code with PKCE `S256` against the school's CAS (`oidcProfile` user info); MiConnect is the client `miconnect`, scopes `openid profile email`.

| Claim | Type | Meaning |
| --- | --- | --- |
| `sub` | string | the school login, `prenom.nom` (contains a dot): the subject MiConnect links on |
| `id` | string | the same login in the CAS's own field |
| `name`, `given_name`, `family_name` | string | display name, first name, last name |
| `email` | string | the school address |
| `auth_time`, `client_id`, `service` | - | protocol, not about the person |

**It does NOT return** affiliation, track, entry year or a student/staff flag (the discovery document advertises 21 standard claims, none arrive): the person declares affiliation, track and entry year at enrolment (D8, D11).

**What MiConnect keeps**: at enrolment, authentik's OIDC base properties overridden by the mapping `miconnect-cas-identity` (`username = sub`, falling back to `id`; `name = name`, or `given_name family_name`); at every later sign-in nothing is rewritten (the link is the source connection, keyed on `sub`).

## The Alumni SSO (`alumni`, SAML 2.0)

**Who**: members of the alumni network on the Alumnforce platform; every student has an account from entry and keeps it. **Protocol**: SAML 2.0, SP-initiated only; MiConnect is the Service Provider (entityID, metadata, ACS `.../source/saml/alumni/acs/` over HTTP-POST). The IdP's metadata lists one SSO endpoint as HTTP-Redirect only, **but it accepts a POSTed request**, so the source is `POST_AUTO`, which lets MiConnect show the link confirmation (D49) first ([authentik](authentik-alumni-and-gates.md#the-alumni-sso-as-built)).

| Item | Shape | Meaning |
| --- | --- | --- |
| NameID | `persistent` format, a 5-digit number | the alumni id, equal to `af_id`; stable (the IdP's metadata lists only `transient` but answers persistent when asked) |
| `af_id` | numeric text | the alumni id |
| `firstname`, `lastname` | text | names (plain names, not URIs) |
| `email` | text | the address registered with Alumnforce |
| `cotisant` | `"1"` or `"0"` | whether the person is a paying member of the alumni association |

No `groups` attribute. **Trust**: the Response AND the Assertion are each signed `rsa-sha256` with `sha256` digests, verified against the IdP certificate pinned in the blueprint (`miconnect-alumni-idp-signing`); nothing is encrypted; MiConnect's requests are unsigned.

**What MiConnect keeps**:

- **at enrolment** (an alumni identity with no MiConnect account, after the routing page): username `alumni-<af_id>`, `name = firstname lastname`, the profile's `firstName`/`lastName` as sent, the Alumni `email` on the account (D46), and the membership read;
- **at every sign-in** through the Alumni source: `attributes.alumni = {cotisant, read_on}` (`cotisant` as a boolean, any other value writes nothing and is logged; `read_on` the Paris date). Nothing else is rewritten: a CAS account keeps its username, name and e-mail;
- **at a link** (already signed in): only the source connection, keyed on the NameID; `cotisant` is first read at the next Alumni sign-in.

`cotisant` is never handed to an application in a claim. MiConnect uses it to decide access to MiGallery and Le Cercle after the free window (D42-D43); Canari's core-service reads it (never stores it) through its read-only account when it signs a person into one of those two sites, so it signs in only someone MiConnect would let in (`libs/contracts/alumni-access.json`, [authentik](authentik-alumni-and-gates.md#the-alumni-sso-as-built)).

## What the applications receive from MiConnect

Applications never see source data; they see MiConnect's claims, built from the account by the scope mappings in `10-mappings.yaml`. Which provider asks for which scope: `50-providers.yaml`.

| Scope | Claim | Built from |
| --- | --- | --- |
| `openid` | `sub` | `hashed_user_id` (authentik's default `sub_mode`), PINNED on the three site providers (`miconnect-cercle`, `-sky`, `-migallery`) because a site keys its accounts by it and a Canari handoff names it |
| `email` | `email` | a SYNTHETIC `<username>@canari.emse.fr`, never the CAS or Alumni address, on every provider but the Jeu BDE (`miconnect-jeu-bde`), which keeps authentik's default mapping and receives the real address ([authentik](authentik-applications.md#jeu-bde)) |
| `school_mail` | `school_mail` | the REAL school address, lowercased: the account's `email` only when the CAS created the account (its `cas-emse` link's identifier is the username) and its domain is exactly `etu.emse.fr` or `emse.fr` (`libs/contracts/mail-domains.json`); absent otherwise (Alumni-created account, no CAS link, another domain, not exactly one address). Canari's production and dev providers only; in the userinfo and never the id_token (`include_claims_in_id_token: false`); Canari stores its class and a keyed digest, never the address ([D13](../mail-client.md#d13---a-senders-canari-face-lead-2026-11-30), [mail-client-transport](../mail-client-transport.md#eligibility)). Mapping `miconnect-claim-school-mail`, tested by `test-school-mail-claim.py` |
| `name` | `firstName`, `lastName` | `attributes.profile` |
| `profile` | `campus`, `cursus` (list of `{formation, promo}`), `posts` (`EMSE`/`ME`/`ALUMNI`) | `attributes.profile`, declared at enrolment, edited by admins only (D10) |
| `profile` | `miconnect_uuid`, `alumni_linked` | the account's uuid (stable across sources); `true` when the Alumni link is held, never the alumni id nor `cotisant` (Canari's providers only) |
| `profile` | `avatar`, `minoGroups` | MiGallery's signed avatar URL; MinoWiki groups |
| `promo`, `formation` | `promo`, `formation` | the first cursus, for older clients |
| `school_status` | `school_status` | legacy, read by no application |

**Consequence**: an application cannot tell whether a person came through the CAS or the Alumni SSO, and must not (D7: the provider is only a way in).
