# Association creation requests - any student asks, the BDE decides

> Owner, 2026-12-24 ("Tout etudiant demande, le BDE valide"). Built in `1.12.4`. Charter: principle 5
> (community: the people closest decide) and principle 7 (simplicity: one creation function).
> Code: `apps/social-service/src/associations/association-creation-requests.{service,controller}.ts`,
> table `association_creation_requests` (migration 246). Rights model:
> [association-permissions](association-permissions.md#creating-an-entity-three-routes-three-tiers).

## The rule

A signed-in student files a request for an **association** or a **list** (never an institution: that
stays a platform admin's act). It names the entity (name, optional description), its kind and the **BDE
it will depend on**. That BDE's `MANAGE_ASSO` holders - and every platform admin - may accept or refuse
it. Direct creation is unchanged: a BDE's `MANAGE_ASSO` holder (`POST /associations`) and the platform
admin (`POST /associations/admin`) still create without a request.

## Which BDE

The BDEs offered are the governors of the requester's OWN spaces (`isReaderSpaceSql`, the spaces they
read): `GET associations/requests/options`. The form defaults to the only one, or to the first when
several govern; naming none with several is `ASSOCIATION_REQUEST_BDE_CHOICE_REQUIRED`, naming a BDE
that governs none of the requester's spaces is `ASSOCIATION_REQUEST_BDE_NOT_YOURS`, and a requester no
BDE governs (a staff account, a student with no space) is refused `ASSOCIATION_REQUEST_NO_BDE`: nobody
could decide, so nothing is filed.

## Routes (`/api/associations/requests`, registered before `associations/:id`)

| Route | Who | Meaning |
| --- | --- | --- |
| `GET options` | signed in | the BDEs to choose from, `pending`, `limit` |
| `POST` | signed in | file `{ name, description?, type, logoUrl?, bdeId? }` |
| `GET mine` | signed in | the caller's own requests, every status |
| `DELETE :id` | the requester | withdraw a pending request |
| `GET pending` | deciders | `{ canDecide, requests }`: a platform admin reads all, a BDE manager those addressed to a BDE they hold `MANAGE_ASSO` in |
| `POST :id/accept`, `POST :id/refuse` | deciders | decide; refuse takes `{ reason? }` (500 chars) |

Typed refusals (`common/association-refusal-codes.ts`, each worded by the client from its code):
`ASSOCIATION_REQUEST_KIND_INVALID` (an institution), `_NO_BDE`, `_BDE_CHOICE_REQUIRED`, `_BDE_NOT_YOURS`,
`_DUPLICATE_PENDING` (409), `_TOO_MANY_PENDING` (409), `_DECIDE_FORBIDDEN` (403), `_ALREADY_DECIDED`
(409), `_BDE_GONE` (409), `_NOT_FOUND`.

## Who decides

`mayAct(user, bdeId, MANAGE_ASSO, { isGlobalAdmin })` - the one predicate of
[association-permissions](association-permissions.md), never a role the route trusts. A member of the
BDE without `MANAGE_ASSO`, a member of another BDE and a student are refused `403`
`ASSOCIATION_REQUEST_DECIDE_FORBIDDEN`. The controller only reads `X-Global-Admin` as the exact string
`true`.

## Accepting

Accepting calls **`AssociationsService.create`**, the one creation function, so every rule of a direct
create applies to a request too (the slug, the cotisation-stem check, the logo allowlist and - when it
lands from `feat/association-homonyms` - the name-uniqueness rule `ASSOCIATION_NAME_TAKEN_IN_SPACE`:
it is NOT reimplemented here). The call passes the BDE as `parentAssociationId`, so the entity's parent
is that BDE and its audience is copied from the BDE once
([a new entity takes its BDE's audience](decisions/2026-12-17/a-new-entity-takes-its-bdes-audience.md)),
with the requester as the creator whose campus picks the rule when the BDE reaches two.

- `create` receives `isGlobalAdmin = true` so that the named BDE is taken as the parent without the
  REQUESTER holding any BDE right (they are a plain student). That is safe only because the decider
  was judged by `mayAct` first, and because accepting re-checks that the BDE still governs a space
  (`ASSOCIATION_REQUEST_BDE_GONE`: a BDE with no space would silently turn the parent into a label).
- The **first admin** is the requester, with the kind's admin preset (`ALL_CORE_FLAGS |
  MANAGE_PAYOUT_ACCOUNT`, narrowed by the kind's excluded flags in `insertMembership`), inserted in
  the SAME transaction as the entity, so a half-made entity never exists.
- The request is **claimed first** by one conditional `UPDATE ... WHERE status = 'pending'`: two
  deciders racing create one entity, the loser gets `ASSOCIATION_REQUEST_ALREADY_DECIDED`. A creation
  that fails (a taken name, say) gives the claim back (the request stays pending, the decider sees the
  typed error) and nothing is told.

## Notices (bell rows, no push)

`association_request_pending` goes to the BDE's `MANAGE_ASSO` holders - or, when the BDE has none, to
the platform admins, so a request never waits for nobody. It is shown while the request still waits and
its reader may still decide it (`BELL_ROW_GATE`). `association_request_decided` goes to the requester
(`meta.outcome`, and `meta.reason` on a refusal). Both carry the client floor `1.12.4`
([legacy-compatibility](legacy-compatibility.md#the-client-floor-of-every-notification-type-owner-2026-11-10)),
and the requester's row opens `/associations/request`, the managers' `/admin/association-requests`.
A notice that fails is logged and never fails the filing: the request is saved.

## The limit on requests (decided from durable state, not a clock)

**At most 3 PENDING requests per account** (`ASSOCIATION_REQUEST_PENDING_LIMIT`), counted from the
table at filing time: a fourth is `409 ASSOCIATION_REQUEST_TOO_MANY_PENDING` until one is decided or
withdrawn. A flood is therefore bounded by what the BDE has not yet read, whatever the time. A partial
unique index refuses the same name (case-insensitive) to the same BDE twice while pending
(`409 ..._DUPLICATE_PENDING`, also the arbiter of a double tap). The route also carries a plain per-user
throttle of 10 a minute, a guard against a stuck form and never the limit that matters.

## Screens

- `/associations/request` (`AssociationRequestPage`): reached from "Demander la creation d'une
  association" on `/associations` (signed-in readers who cannot create directly); the form, the
  places left, and "Mes demandes" with the status, the reason of a refusal, a link to the created
  entity and a "Retirer" on a pending one.
- `/admin/association-requests` (`AssociationRequestQueue`), the `todo` group of the admin hub beside the
  pending-events queue, opened to BDE managers and platform admins (`BDE_OR_GLOBAL`).

## Left out, on purpose

- **The logo at filing.** The API takes an optional `logoUrl` (the same allowlist as a direct create)
  but the form offers no upload: a logo is uploaded against an existing entity (`POST :id/logo`), so
  the first admin adds it on the management page once accepted. A pre-entity upload slot is a
  separate piece ([backlog](backlog.d/association-request-logo-and-badge.md)).
- **A count badge for the queue** in the navigation bar (the agenda queue has one): bell rows tell the
  managers meanwhile.
- **Name uniqueness**: owned by `feat/association-homonyms`, reached through `create`.

Proof: `association-creation-requests.service.spec.ts` (file, accept, refuse, withdraw, who decides, a
non-BDE refused, an institution refused, a duplicate pending, the limit, the claim race, a failed
creation), `association-creation-requests.controller.spec.ts` (guards, route order, the admin header),
and the frontend `AssociationRequestPage` / `AssociationRequestQueue` / `requestRefusal` tests.
