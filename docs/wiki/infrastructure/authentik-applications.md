# Authentik: the applications, their providers and redirect URIs

Purpose: which applications MiConnect serves, who may enter each, what each Canari provider lets a client
come back to, and how to diagnose a provider. The providers are in `50-providers.yaml`, the applications in
`60-applications.yaml` ([blueprints](authentik-blueprints.md)).

## The applications, and who may enter each

Every provider authorizes through `miconnect-authorization` ([terms](authentik-terms-of-use.md)) and every
issuer is `https://miconnect.emse.fr/application/o/<slug>/`, read from the host a client asks (the older name
`auth.canari-emse.fr` still answers with ITS name in `iss`: a client configures the `miconnect.emse.fr`
form only). A `client_id` is not a secret; client secrets are in no file.

| Application (slug) | Provider | Who may enter | Refresh grant |
| --- | --- | --- | --- |
| Canari (`canari`, `canari-dev`, `canari-local`) | `miconnect-canari`, `-canari-dev`, `-canari-local` | anybody signed in (dev and local: hidden tiles, not gated) | yes |
| Cercle (`cercle`) | `miconnect-cercle` | the cotisant gate OR group `acces-cercle` | no |
| MiGallery (`migallery`) | `miconnect-migallery` | the cotisant gate OR `acces-migallery` | no |
| MinoWiki (`mino-wiki`) | `miconnect-mino-wiki` | the cotisant gate OR `acces-mino-wiki` OR a `mino-*` group | no |
| Reseau MDE (`reseau`) | `miconnect-reseau` | the groups `acces-reseau` (admin) and `acces-reseau-lecture` (read-only) ONLY | no |
| Sky (`sky`) | `miconnect-sky` | anybody signed in (gate written disabled) | yes |
| Jeu BDE (`jeu-bde`) | `miconnect-jeu-bde` | anybody signed in | yes |

The Archives MINO application is retired (`state: absent`; [mino-access](mino-access.md)). Gates and why the
refresh is closed: [alumni and gates](authentik-alumni-and-gates.md).

## The three Canari providers

| Provider | Used by | Authorized redirect URIs (all STRICT) |
| --- | --- | --- |
| `miconnect-canari` | production: web and the stores' STABLE builds | `https://canari.emse.fr/auth/callback`, `https://canari-emse.fr/auth/callback` (the old origin), `fr.emse.canari://callback` |
| `miconnect-canari-dev` | `dev.canari-emse.fr` and every PRE-RELEASE build, TestFlight and Play tester tracks | `https://dev.canari-emse.fr/auth/callback`, `fr.emse.canari://callback`, `https://canari.emse.fr/auth/mobile-callback` ([the https return](../frontend/modules/auth.md#the-phone-sign-ins-https-return)) |
| `miconnect-canari-local` | the local estate on a workstation, the harness APK | `http://localhost:8081/auth/callback`, `http://localhost:1420/auth/callback`, `http://127.0.0.1:1420/auth/callback`, `fr.emse.canari://callback` |

Each also lists a `logout` URI per web origin (`<origin>/login`) and `fr.emse.canari://signed-out`, and runs
the invalidation flow `miconnect-invalidation-signout`.

**Rules in force**

- **The three differ in web origins and in nothing else.** `fr.emse.canari://callback` is on all three
  because the SAME packaged app talks to all three: a build selects its estate with
  `VITE_AUTHENTIK_CLIENT_ID` and an API URL, never with an identifier (dev and prod builds share the bundle
  id, so they cannot coexist on one phone and the scheme has no routing ambiguity). The fix for a missing
  scheme belongs on the provider, not in the app. `frontend/src/lib/mobile/oidcRedirectScheme.test.ts`
  asserts the app half (the scheme `oidcRedirectUri()` builds is declared by `tauri.conf.json`); nothing in
  this repository sees authentik's database except the blueprints.
- **A client comes back to a fixed URI**: no provider uses a regex, and the set is cut to what clients use
  (the evidence is the identity provider's own `authorize_application` events, which carry the redirect URI
  they ended on). `canari-emse.fr` stays on production while a browser that cached the app there can still
  start a sign-in from it; it goes with the origin ([estate-migration](estate-migration.md)). The rule is in
  [durable-rules](../durable-rules-services-migrations-storage-infra.md).
- **Every provider here is confidential**, so a code handed to the custom scheme is worthless without the
  client secret only that estate's backend holds. A scheme widens what may RECEIVE a code, never what may
  exchange one.
- **`redirect_uris` is a list of `RedirectURI` objects** (`matching_mode`, `url`), not the newline text the
  admin UI shows. In `ak shell` it must be REASSIGNED whole (`p.redirect_uris = [...]`): appending to the
  list `p.redirect_uris` returns and saving silently keeps the old value, because the attribute is rebuilt
  from the stored JSON on every read.
- **A hand mutation lives in authentik's Postgres only**, so a restore from a backup older than a
  blueprint-managed change brings it back missing; the blueprints re-apply at the next stable.

## Diagnosing a provider

- **The log that settles it**: `docker logs miconnect-server-1` is an ACCESS LOG. Every
  `/application/o/authorize/` appears with status, `redirect_uri` and the client's `user_agent`. Read it
  before theorising about a client branch ([mobile](../frontend/mobile.md)).
- **"Redirect URI Error"** at the last hop of a phone sign-in names the provider's configuration, not the
  client: the scheme is missing from the provider's list.
- **A custom scheme hides the real error.** authentik reports an `AuthorizeError` by redirecting to the
  client's `redirect_uri`, and Django allows `http`, `https` and `ftp` only, so on `fr.emse.canari://` the
  client sees a bare `400` and the server logs `django.security.DisallowedRedirect`. Replay the request against
  the provider's https redirect URI to read it (`302 ...?error=invalid_request`).
- **A provider with an empty `grant_types` refuses every authorization** (`check_grant` raises
  `invalid_request`), the web URI included. The list authentik creates a provider with is
  `authorization_code`, `hybrid`, `implicit`, `client_credentials`, `password`, device code, `refresh_token`.
  Faults stack: the redirect-URI check runs first and masks the grant check, so verify by PROBE, not by
  re-reading the field just written. Probe, on every redirect URI, with no account or secret:

```sh
for uri in "https://dev.canari-emse.fr/auth/callback" "fr.emse.canari://callback"; do
  enc=$(python -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$uri")
  curl -s -o /dev/null -w "$uri -> %{http_code} %{redirect_url}\n" \
    "https://miconnect.emse.fr/application/o/authorize/?client_id=$CID&redirect_uri=$enc&response_type=code&scope=openid+profile&state=probe"
done
```

  The answer to look for is a `302` to `/if/flow/miconnect-auth/` (the provider is willing; what remains is
  the person's credentials). A `302 ...?error=<code>` is a readable fault; a `400` with `DisallowedRedirect`
  is the mobile scheme with another fault behind it.

## The Reseau console of the MDE network

The supervision console of the Rootz association's network signs its operators in through MiConnect.

- **A confidential client with PKCE**: it holds the secret and sends an S256 challenge, which authentik then
  enforces. **Code grant only**, because a refresh token would outlive a removal from the group.
- **One strict redirect URI**, `https://reseau.rootz-emse.fr/auth/callback`, no logout URI. Scopes `openid`,
  `profile`, `name`. **`profile` is the console's OWN mapping `miconnect-claim-reseau-profile`**, not
  authentik's managed one, which would send the name of EVERY group of the person: it gives `name`,
  `given_name`, `preferred_username` and `groups`, the last filtered to the two groups, which is how the
  console tells admin from read-only. Nothing of the profile, cursus, status or e-mail.
- **`sub` is `hashed_user_id`, which is NOT pairwise**: the same person has the same `sub` at every provider
  of the instance. Accepted: authentik 2026.8 offers no pairwise mode.
- **Two group bindings admit, engine mode `any`** (orders 0 and 1, each `enabled: true`, `negate: false`),
  because an application with no enabled binding admits every account, so a binding deleted, disabled or
  negated by hand shows in the daily dry run and is written back by the next stable. `all` would demand BOTH
  groups. No cotisant or Alumni gate: that rule is for the ecosystem's member services; an operator console
  is admitted by its operators' names alone. The groups are in the blueprint, their members are added by an
  authentik administrator by hand (removal takes effect at the next sign-in).
- **The `groups` claim sees DIRECT membership only** (`request.user.groups.filter`): a member admitted through
  a child group passes the binding but receives `groups: []`. Add operators to the group itself, or make the
  mapping walk `all_groups()`.
- **The console MUST check `aud` equal to its `client_id` and `iss` equal to
  `https://miconnect.emse.fr/application/o/reseau/`** besides the signature, because every provider signs
  with the SAME key pair, so a token minted for another application verifies on signature alone.
- Its client secret is generated by authentik at the first apply, lives in MiConnect's database only and
  reaches the console by a pipe ([MIGRATION](../../../infrastructure/MIGRATION.md#3-github-secrets)).
- `test-blueprints.sh` asserts it all (`RESEAU-APP-OK`): fields, mappings, bindings, a person in neither group
  refused and not listed, an admin and a read-only member each given a code whose `groups` is their one group.

## Jeu BDE

Created by hand in the admin and KEPT by the owner, then written into the blueprints exactly as production
runs it, so the repository describes production and a later hand change shows in the drift. It differs from
our sites, and the blueprint keeps every difference: authentik's DEFAULT `openid`/`email`/`profile` mappings
(the account's real e-mail), claims in the id_token, no policy binding, no authentication flow of its own,
one strict loopback redirect (`http://localhost:5173/auth/callback`), the code AND the refresh grant
(`refresh_token_validity: days=30`; with no binding there is no removal for a refresh to outlive). Its client
secret is named nowhere; `test-secrets-kept.py` checks each provider's secret survives a second apply.
Sending the real address is a MATERIAL change of the MiConnect terms, already folded into the current
version. Tightening it (a real redirect, our mappings, a gate) is its owner's call.

## How to verify

`bash infrastructure/authentik/test-blueprints.sh` (`RESEAU-APP-OK`, `test-secrets-kept.py`,
`test-refresh-gate.py`); the probe above after touching any provider.

## See also

[authentik](authentik.md) · [blueprints](authentik-blueprints.md) · [alumni and gates](authentik-alumni-and-gates.md) ·
[mino-access](mino-access.md) · [identity-sources](identity-sources.md)
