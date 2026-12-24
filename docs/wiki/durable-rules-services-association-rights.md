# Rules: association rights, posts and agenda

An association has members who hold rights (flags in a bitmask such as `MANAGE_MEMBERS`, `POST_AS_ASSO`, `MANAGE_EVENTS`); platform admins and BDE (student union) super-admins sit above them as tiers. Most defects here are two places answering "may this user do this" differently, or a client guessing a permission the server never sent. Read these before adding a right, a control, a guard or an agenda surface.

## Where the code is

- `apps/social-service/src/associations/` - `associations.service.ts` (`mayActOnAssociation`, `SUPER_ADMIN_EXCLUDED_FLAGS`, `isUserBdeAdmin`), `member-flag-ceiling.ts`, `association.projection.ts`, `associations.controller.ts`.
- `apps/social-service/src/admin-queues/admin-queues.service.ts` - `isContentModerator`.
- `apps/social-service/src/posts/` - `canManage`, `canPin`, `canReport` capabilities (`post-openable.ts`).
- `frontend/src/lib/associations/` - `permissions.test.ts`, `accent.test.ts`, `api.ts`; `frontend/src/lib/seo/renderHead.ts` - `escapeHtmlAttribute`.

## Rules

### One predicate per right

- **A right is one predicate, and a tier is an argument to it; never an `|| isAdmin` per call site.** Because per-call-site copies drifted into four disagreeing answers. The flags a tier does not exercise live in one named set, `SUPER_ADMIN_EXCLUDED_FLAGS`, on the entity, with the reason. Read every right through `mayActOnAssociation`.
- **The platform admin tier is opt-in per act, never the default** (owner, 2026-12-24). `mayAct` honours `isGlobalAdmin` only with `platformAct: true`, so a new route that forwards the header gets the member answer and the admin must seat themselves; a platform act is a marker (`@PlatformAct()`) a test lists exactly. Because the admin bypass had spread to every route, which made "admin" a way to read answers, vaults and exports without a trace. [Decisions](decisions/2026-12-24/a-platform-admin-acts-in-an-association-only-once-seated.md).
- **A right to write rights names which bits.** An ordinary granter grants, revokes or removes a member holding only the bits it holds (`member-flag-ceiling.ts`, judged at the write); the platform admin and a BDE super-admin are uncapped, the latter audited when it writes a flag its tier does not inherit. What a tier exercises and what it may write are two questions.
- **A power that confers a tier is bounded at the tier's granularity.** Governance is per space, so the audience a BDE may write is per space too; a per-campus bound let one BDE make itself super-admin of another's association.
- **When several routes write one resource, the right to write it is one named assertion they all call.** Because a guard pasted per route is one the next route forgets (two image routes carried only the sign-in guard while their comments claimed a permission). Read what the code asserts, never what the comment claims.
- **A tier's predicate lives where every surface can call it.** "May this user moderate content" is `isContentModerator` on the service; otherwise the second surface invents a narrower one.
- **A check written `if (callerId)` is a default-open door.** A path that passes no caller is then the most trusted. Give the trusted caller its own route and guard, and let the function take no caller.
- **Whoever benefits from a state may never assert it.** A `paid` flag, a granted tag and a purchase record are set by the party that took the money (a signature-verified webhook, or a manager recording cash), never by the person who owes it.
- **What is published in an association's name belongs to the association.** Editing and deleting follow `POST_AS_ASSO`, so any officer may correct it and a former officer may not; authorship grants nothing extra.

### Screens and served capabilities

- **A field the server strips for privacy cannot be the field a client derives a permission from.** Association posts carry no `authorId`, so a client comparing it to the current user never matches and fails silently. The server serves the capability per reader, computed from the same predicate as the write guard.
- **One served field per control.** `canManage`, `canPin` and `canReport` are answered separately, each with a guard calling the same predicate, because controls that sit together do not share a rule.
- **A withheld field is not a zero.** `listMembers` returns the bitmask only to a `MANAGE_MEMBERS` holder; a client that invents `0` or `ALL_CORE_FLAGS` for an absent value and saves it escalates privilege. Absent means the sides disagree: report it, never repair it.
- **The screen that grants a right must offer every right that exists.** A right missing from the members editor's label list can be handed out at creation and never seen or revoked. Enforced by: a test that the admin preset is covered by that list.
- **Gate a container on the widest right inside it, and each control on its own.** The Danger tab holds archive (`MANAGE_MEMBERS`) and delete (global admin): gating the tab on the strictest hid everything. A destructive control defaults to `false`, offered on explicit grant.
- **A probe that decides a redirect is awaited.** The admin layout must not bounce a visitor while a background tier probe is still running; background is right for an item that can appear late, never for a gate. See [admin](frontend/modules/admin.md).
- **A second surface for an existing action mirrors the server's rule, not the first surface's.** A `VALIDATE_EVENTS` holder had the right and nowhere to use it.
- **What a modal hides because it is redundant is a decision of the page, never of `canEdit`.**
- **A right the server accepts needs a list that shows its subjects.** Adding a permission to a server check means enumerating the screens that must list what it now reaches (`assertFormManager` accepted `MANAGE_FORMS` on the linked association while `/forms` listed only owned forms).
- **A disabled control claims someone with more rights could use it.** For a value immutable by design, render text, not a greyed-out picker.
- **A flag is what its call sites do.** One with no guard metadata may be enforced inline or dead; measure call sites before merging or deleting flags.

### Identity, colour and markup

- **A field nothing reads back is deleted with its control and validator.** Trace a stored value to the code that renders or spends it; a "which association collects" field was written but never acted on.
- **An `{#each}` key is an identity, never a label.** Lists of owner plus co-owners are keyed on `associationId`; a name can repeat and then Svelte throws `each_key_duplicate`. Identity travels with the data, from the side that knows it. See [calendar](frontend/modules/calendar.md#the-page-is-not-the-owner-of-everything-it-lists).
- **One association is one colour.** Use `color?.trim() ||` (never `color ??`, which keeps an empty string) with the fallback seeded by `id` (it survives a rename), at every site. Enforced by: the tree guard `frontend/src/lib/associations/accent.test.ts`, which reads `.ts` as well as `.svelte`.
- **Markup built as a string escapes every interpolated value, attributes included, with `escapeHtmlAttribute`.** A stored image URL is held to an allowlist (own media, or https) on write, and the reader drops any other scheme.

## See also

- [association-permissions](association-permissions.md)
- [services/social-service](services/social-service.md)
- [frontend/modules/posts](frontend/modules/posts.md), [frontend/modules/associations](frontend/modules/associations.md), [frontend/modules/forms](frontend/modules/forms.md)
- [frontend/design-reference](frontend/design-reference.md)
