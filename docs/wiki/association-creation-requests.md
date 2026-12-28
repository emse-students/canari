# Association creation requests - any student asks, the BDE decides

> Owner, 2026-12-24 ("Tout etudiant demande, le BDE valide"). Built in `1.12.4`. Charter: principle 5
> (community: the people closest decide) and principle 7 (simplicity: one creation function).
> Code: `apps/social-service/src/associations/association-creation-requests.{service,controller}.ts`,
> table `association_creation_requests` (migration 246). Rights model:
> [association-permissions](association-permissions.md#creating-an-entity-three-routes-three-tiers).

## The rule

A signed-in student files a request for an **association** or a **list** (never an institution: that
stays a platform admin's act). It names the entity (name, optional description), its kind and the **BDE
it will depend on**. That BDE's `MANAGE_ASSO` holders - and a platform admin, for a BDE that has none - may accept or refuse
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
| `GET pending` | deciders | `{ canDecide, requests }`: the requests addressed to a BDE the reader holds `MANAGE_ASSO` in, plus - for a platform admin - those whose BDE has no such holder |
| `POST :id/accept`, `POST :id/refuse` | deciders | decide; refuse takes `{ reason? }` (500 chars) |

Typed refusals (`common/association-refusal-codes.ts`, each worded by the client from its code):
`ASSOCIATION_REQUEST_KIND_INVALID` (an institution), `_NO_BDE`, `_BDE_CHOICE_REQUIRED`, `_BDE_NOT_YOURS`,
`_DUPLICATE_PENDING` (409), `_TOO_MANY_PENDING` (409), `_DECIDE_FORBIDDEN` (403), `_ALREADY_DECIDED`
(409), `_BDE_GONE` (409), `_NOT_FOUND`.

## Who decides

One answer, asked three ways (`mayDecide` in code, `MAY_DECIDE_SQL` for the queue and the bell gate, and
**again inside the accepting transaction**): the account holds `MANAGE_ASSO` in the request's BDE
(`mayAct(user, bdeId, MANAGE_ASSO)`, the one predicate of [association-permissions](association-permissions.md),
asked WITHOUT the platform-admin flag: a bare `X-Global-Admin` grants nothing inside an association, owner
2026-12-24, the decision "a platform admin acts in an association only once seated", branch `feat/admin-elevation-principle`),
OR it is a platform admin and the BDE has **no** `MANAGE_ASSO` holder at all - the **platform rescue**: a
request must never wait for nobody, so that one platform act is kept. A member of the BDE without
`MANAGE_ASSO`, a member of another BDE, a student, and a platform admin where the BDE has a manager are
refused `403` `ASSOCIATION_REQUEST_DECIDE_FORBIDDEN`. The controller only reads `X-Global-Admin` as the
exact string `true`.

## Accepting

Accepting calls **`AssociationsService.createFromRequest(request, decider)`**, which runs the SAME create
path as a direct create (the slug, the cotisation-stem check, the logo allowlist and - when it lands from
`feat/association-homonyms` - the name-uniqueness rule `ASSOCIATION_NAME_TAKEN_IN_SPACE`: it is NOT
reimplemented here, it lives in the shared transaction). The BDE is the entity's parent and its audience
is copied from the BDE once
([a new entity takes its BDE's audience](decisions/2026-12-17/a-new-entity-takes-its-bdes-audience.md)),
with the requester as the creator whose campus picks the rule when the BDE reaches two.

Everything that matters happens in **ONE transaction** (`insertAssociationTx`), nothing is given back:

- the request row is locked `FOR UPDATE` and must still be `pending` (`ALREADY_DECIDED`);
- the BDE is a **mandatory** parent, asserted there to still be a BDE governing a space
  (`ASSOCIATION_REQUEST_BDE_GONE`) - never the display-label fallback a direct create has;
- the **decider** is judged there (a `MANAGE_ASSO` holder of the BDE, or the platform rescue), and is the
  **granter** of the first admin's seat; the dependency journal names the decider as the actor;
- the requester must still exist, and is seated as **first admin** with the kind's admin preset
  (`ALL_CORE_FLAGS | MANAGE_PAYOUT_ACCOUNT`, narrowed by the kind's excluded flags in
  `insertMembership`);
- the claim (`UPDATE ... WHERE status = 'pending'`, with `createdAssociationId`) is written last. Any
  refusal (a taken name, say) rolls the whole transaction back, so the request is still pending, the
  decider sees the typed error and nothing is told.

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
table at filing time, **in the same transaction as the insert under `pg_advisory_xact_lock(hashtext(requesterId))`**
(an unlocked count-then-insert let ten parallel posts with distinct names all pass; proven against
PostgreSQL in `association-creation-requests.integration.spec.ts`, which fails without the lock): a fourth is `409 ASSOCIATION_REQUEST_TOO_MANY_PENDING` until one is decided or
withdrawn. A flood is therefore bounded by what the BDE has not yet read, whatever the time. A partial
unique index refuses the same name (case-insensitive) to the same BDE twice while pending
(`409 ..._DUPLICATE_PENDING`, also the arbiter of a double tap). The route also carries a plain per-user
throttle of 10 a minute, a guard against a stuck form and never the limit that matters.

## The logo chosen while filing, and the navigation badge (1.12.4)

**The logo.** The form crops a square (`SquareImageCropper`, the editor's own) and uploads it BEFORE the
request exists, as a PUBLIC media object through `MediaService.uploadRaw` (the way a group avatar goes up;
`uploadRequestLogo`, resized server-side to 512px WebP): the entity route `POST :id/logo` needs an existing
association, this one needs none. The request carries the own-media address as `logoUrl`
(`/api/media/public/<id>`, inside the existing allowlist). Filing proves the requester uploaded that
object INSIDE the filing transaction, under the media-reference lock (`citePublicMediaInTx`, `403 IMAGE_NOT_YOURS`: ids are not secrets; the ownership check is also the citation that clears a drain's reservation, so lock, cite, write); an https address names no
object of ours and asks nothing. Accepting copies the address onto the entity, which cites the image from
then on. **A request that ends without an entity (refused, withdrawn) clears its `logoUrl`**, so nothing
cites the image and the daily public-image reclaim collects it
([media-reclaim](services/media-reclaim-and-erasure.md)). A failed upload is said in the form and never
blocks filing without a logo.

**The badge.** `association-requests` is the fifth queue of `GET /api/moderation/admin-queues`
([admin](frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)): the pending
requests the caller may decide, by the SAME predicate as the queue page (`REQUEST_MAY_DECIDE_SQL`), absent
for an account that decides none. No page marks it "seen", so the navigation dot counts the whole queue
(`adminQueueCounts.news`). `AdminQueueSignal` tells the deciders (the BDE's `MANAGE_ASSO` holders, and the
platform admins only while it has none) when a request is filed, accepted, refused or withdrawn. The hub
row of `/admin/association-requests` carries the same count.

## Screens

- `/associations/request` (`AssociationRequestPage`): reached from "Demander la creation d'une
  association" on `/associations` (signed-in readers who cannot create directly); the form, the
  places left, and "Mes demandes" with the status, the reason of a refusal, a link to the created
  entity and a "Retirer" on a pending one.
- `/admin/association-requests` (`AssociationRequestQueue`), the `todo` group of the admin hub beside the
  pending-events queue, opened to BDE managers and platform admins (`BDE_OR_GLOBAL`); a platform admin
  finds there only the requests of a BDE with no manager.

## Left out, on purpose

- **A membership change moves no badge by itself.** The badge is told when a request is filed, accepted,
  refused or withdrawn; adding or removing a `MANAGE_ASSO` holder, and an account erasure, send NO signal:
  the counts refresh at the next fetch (app open, socket reopen), as the bell gate already does.
- **Name uniqueness**: owned by `feat/association-homonyms`, reached through `create`.

Proof: `association-creation-requests.service.spec.ts` (file, accept, refuse, withdraw, who decides, a
non-BDE refused, an institution refused, a blank name, a duplicate pending, the limit, the non-elevated
platform admin), `associations.service.create-from-request.spec.ts` (the in-transaction judgement of
the decider, the BDE and the claim), the PostgreSQL `association-creation-requests.integration.spec.ts`
(the parallel limit), `association-creation-requests.controller.spec.ts` (guards, route order, the admin header),
and the frontend `AssociationRequestPage` / `AssociationRequestQueue` / `requestRefusal` tests.
