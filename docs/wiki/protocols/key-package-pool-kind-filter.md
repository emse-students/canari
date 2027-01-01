# The conversation-kind filter and the typed refusal of a legacy KeyPackage (2026-12-29)

Split from [key-package-pool](key-package-pool.md) (page budget). Design and the gate's three
conditions: [the DM marker entry](../backlog.d/dm-marker-signed-in-the-group-context.md) and the
[legacy-compatibility row](../legacy-compatibility.md#2026-12-26---groups-marked-with-the-conversation-kind-are-held-back-until-every-client-advertises-the-capability).
**The server filter is OPEN since `1.12.6`** (owner, 2026-12-30, *"Retirer les anciennes clés côté serveur"*): it flips
FIRST and ALONE, non-destructive (no row is deleted), and each app republishes a current package at its next
connection. The client refusal below only fires on a marked group, and no group is marked while
`CONVERSATION_KIND_MARKER_OPEN` is `false` (it follows once the census reads ZERO twice a week apart).
**Measure before and after** with the two read-only counts: `tools/read-only-sql/key-package-kind-served.sql` (one
query, served rows per table as `new` / `old` / `unreadable`, verified against a real PostgreSQL) and the exact
per-row census `tools/key-package-kind-census/`; the two must agree.

## The server never hands out a package a marked group would refuse (decision 2)

`KEY_PACKAGE_KIND_FILTER_OPEN = true` (1.12.6; `false` before) in `apps/chat-delivery-service/src/utils/key-package-kind.ts`,
the twin of the client's `CONVERSATION_KIND_MARKER_OPEN`, flipped by a pull request (first, alone), never by
an environment variable. `readLeafExtensionTypes` walks the clear prefix of a published KeyPackage
(`version || suite || init_key || leaf_node` to the capabilities' extension list; nothing is verified,
as in `readKeyPackageLeaf`), the TS twin of `tools/key-package-kind-census/census.mjs`. Open:

- **A one-time row that lacks type `0xF1CA` is passed over by the claim** (bounded at 50 per claim),
  never deleted (the row is the device's pool and expires on its own) and never served; the claim
  serves the first one that lists it. `[KP] ... passed over N one-time package(s)` is said once per
  device, then at each power of ten (`RepeatCounter`): after the floor it means a pool the remint
  missed, and its rate says whether the floor was lifted too early.
- **A static row that lacks it, with nothing servable left, is a typed 404** whose body reason is
  `lacks_conversation_kind` (`KeyPackageRefusal`). A client that predates the reason reads
  `unrecognized` and KEEPS the invitation (nothing retires on a reason it cannot judge); this build
  knows it, retires nothing either (not in `RETIRING_REFUSALS`), and reads the device as `published`
  for the commit gate (the row exists; only a marked group cannot take it yet).
- **An unreadable package is served**, with a warn: the filter's question is "does a READ package lack
  the type", and the adder's own validation types a malformed one. Never counted as "has the type".
- **A peek stays a presence answer**, filter or not: the device panel must still list, and let the
  owner revoke, a device that cannot be added to a marked group yet.
- Shut, every branch above is the old behaviour (pinned in `devices.controller.kind-filter.spec.ts`); the
  constant's value is pinned in `key-package-kind.spec.ts`, so flipping it back is a reviewed change.

## The typed refusal of an Add (client)

openmls refuses an Add of a leaf whose capabilities lack a group-context extension the group carries,
with an untyped error that sinks the WHOLE batch. Two typed refusals replace it, both only for a
group whose signed context carries a marker (absence = legacy = takes any package):

- **In the engine**, `stage_add` skips such a package with `SkippedKeyPackageReason::LacksConversationKind`
  (wire name `lacks-conversation-kind`, in the TypeScript union and in the skipped-device report to the
  server): the other devices of the batch are still added.
- **Before anything is staged**, `refuseLegacyPackages` (`BaseMlsService`) throws
  `KeyPackageLacksConversationKindError` (`conversationKind.ts`) from `addMember` and `replaceMember`
  when the one package lacks the type, and from `addMembersBulk` only when EVERY package does (a mix
  reaches the engine and is skipped by type). It reads `getConversationKind` and
  `keyPackageListsConversationKind`; an unreadable kind is left to the engine, an unreadable package
  counts as current. The refusal is logged at warning level, names the device, and NEVER creates an
  unmarked group in its place. `actions.ts` keeps the pending row (the device joins once it publishes a
  current package) and does not kick or re-add.

Tests: `conversation_kind.rs` (typed skip beside an added package, unmarked group admits a legacy
package), `BaseMlsService.deviceTrust.test.ts`, `key-package-kind.spec.ts`,
`devices.controller.kind-filter.spec.ts`, `mlsDeliveryApi.deviceKeyPackage.test.ts`.

## Own-publication reads (one per settled round)

`awaitOwnKeyPackagePublished` used to peek once per group (about 131 requests per connection). It now
remembers the server's `published` statement against the key-package settle count
(`ownPublishedAtSettle`) and reads again only after a round settles; never while a round runs, and an
answer that overlapped a round is not remembered. An event, not a clock.
