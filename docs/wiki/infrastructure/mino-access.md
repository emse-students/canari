# Mino access: who may enter the wiki, and who may do what on it

`mino.emse.fr` (Wiki.js, the application `mino-wiki`) signs in through MiConnect (authentik). Access is managed in ONE place: **authentik groups**, mapped to a role on the wiki (administrator, editor, student, guest). The archives site (Omeka S) is retired ([below](#archives-mino-is-retired)).

The configuration, the local patch of the OIDC module and the traps found are operating notes for products that are not Canari, kept in the operators' private notes. Two rules survive here: group names on the Wiki.js side must match the claim, and a private media must never be reachable by its direct URL (check the file route, not only the page).

## Who may enter: the same cotisant gate as MiGallery and Le Cercle

MinoWiki is gated exactly like MiGallery and Le Cercle (D42-D43, [profiles-and-access](../miconnect-alumni-link.md)): the application `mino-wiki` carries the SAME expression policy `miconnect-access-window-post-or-cotisant` (one policy for the three sites, never a copy), a group of its own `acces-mino-wiki` (the nominative exception an admin grants), and `policy_engine_mode: any`, in `60-applications.yaml`. A person enters within five years of their entry year, with a post (EMSE, ME, ALUMNI), as an Alumni cotisant read this calendar year, as a member of `acces-mino-wiki`, or **as a member of a `mino-*` group**.

- **The wiki's own roles pass the gate.** Its administrators and editors are the members of the `mino-*` groups (created by hand in production, sent in the claim `minoGroups`); `acces-mino-wiki` is created empty, so without a third binding one of them past the window with no post and no contribution would be locked out of the wiki they run. The expression policy `miconnect-mino-wiki-roles` (order 2) admits a person with a DIRECT group named `mino-*`, the same predicate as the claim, so whoever the wiki gives a role to can reach it. It is not a copy of the gate's rule and says nothing when it refuses, so a refused person reads the gate's message.
- **What a refused person sees**: the gate decides at `/application/o/authorize/`, before any wiki page: authentik's own "access denied" page carrying the policy's message ("this service is reserved to alumni cotisants after your first five years; if you paid this year, sign in once to MiConnect with your Alumni account"). Canari opens no link to the wiki.
- **No refresh grant**: authentik's refresh grant evaluates no application binding, so `miconnect-mino-wiki` lists `authorization_code` alone, as every gated provider must ([authentik](authentik-alumni-and-gates.md#the-refresh-grant-is-closed-on-gated-providers)).
- **core-service's handoff gate does not recognise the wiki's shape**: its allowlist (`ALUMNI_GATED_APPLICATIONS`) stays MiGallery and Le Cercle, and a mint for the wiki is refused `policy_bound` (safe, and moot since the wiki is in no handoff registry; `handoff-access.spec.ts`).
- **Tests**: `test-consent-flow.py` runs every case of `libs/contracts/alumni-access.json` on the three applications through authentik's policy engine, proves a `mino-*` member past the window enters the wiki and neither other site, and that a group merely containing `mino` admits nobody; `test-refresh-gate.py` requires the wiki among the gated providers.

## Archives MINO is retired

Archives MINO (Omeka S, application `archives`, provider `miconnect-archives`) is retired: its content lives in MinoWiki. **An entry merely removed from a blueprint deletes nothing in authentik**, so the blueprints carry `state: absent` entries, applied by the next stable:

| Object | Where | Effect |
| --- | --- | --- |
| application `archives` | `60-applications.yaml` | `state: absent`: deleted, with its tile |
| OAuth2 provider `miconnect-archives` | `50-providers.yaml` | `state: absent`: its client id and secret stop working |
| redirect stage `miconnect-logout-redirect-archives` | `40-authentication.yaml` | RENAMED in place to `miconnect-logout-redirect-mino`, target `https://mino.emse.fr/` |

MinoWiki's sign-out (flow `miconnect-invalidation-mino`, one stage at order 10) once redirected to the archives' name, so the stage is renamed by the repository's rename shape (an entry found by its PK while the old name exists, then the entry describing it by the new name): the same object and its binding are repointed, where a new name in `identifiers` alone would create a second stage and binding at order 10. `test-blueprints.sh` asserts after the apply that the application and provider are gone, no object carries the archives name, and the flow runs exactly that one stage with that target (its upgraded leg proves the deletion and rename on an instance that had them).

**Removal order**: (1) the stable applies the blueprints; (2) then the operators remove the redirect container and tunnel route of the archives name (private notes), not before, because until the stable MinoWiki's sign-out still lands there; (3) last, the edge: the tunnel route is deleted in the Cloudflare dashboard (the API token cannot manage tunnels), then the DNS record if one is left. Verified when the name no longer answers and a MinoWiki sign-in and sign-out land on `mino.emse.fr`. The MiConnect terms (`/legal/miconnect`) no longer mention the archives and the cotisant rule names the wiki (a minor revision, nobody asked to accept again).

## The provider's callbacks follow the wiki's version

`infrastructure/authentik/blueprints/50-providers.yaml` is what every STABLE deploy writes to the production identity provider (`serve-prod.yml`, `apply-blueprints.sh apply`), so a callback changed by hand on the live provider is overwritten at the next stable. Wiki.js 3 calls back on `/_api/auth/<strategy id>/callback` and returns to the site root after a sign-out. **Changing a callback is a pull request on that file**, never only an edit in the admin interface. The same apply detaches any property mapping the provider's `property_mappings` list does not name, so `miconnect-claim-mino-groups` (claim `minoGroups`) lives in `10-mappings.yaml` and the provider's list names it, or the wiki receives no group and its admins lose their rights.
