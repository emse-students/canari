# The conversation-kind filter and the typed refusal of a legacy KeyPackage (2026-12-29)

Split from [key-package-pool](key-package-pool.md) (page budget). Design and the gate's three
conditions: [the DM marker entry](../backlog.d/dm-marker-signed-in-the-group-context.md) and the
[legacy-compatibility row](../legacy-compatibility.md#2026-12-26---groups-marked-with-the-conversation-kind-are-held-back-until-every-client-advertises-the-capability).
Both halves below are BUILT and INERT: the server switch is off by default, the client refusal only
fires on a marked group, and no group is marked while `CONVERSATION_KIND_MARKER_OPEN` is `false`.

## Why the filter is NOT opened ahead of the marker (deep review of #5608, 2027-01-01)

The owner chose on 2026-12-31 (evening) to retire the old packages server-side, flipping the filter first. A review
showed that flip is harmful and buys nothing, so the lead did not flip it
([open question](../open-questions.md)):

- **The bulk claim drops the device.** `getUserDevices` (`GET mls/devices/:userId`, claim mode) is what
  every DM creation (`groupCreation.ts`) and group create or add reads. It resolves one package per device
  and DROPS a device whose resolution is a refusal. About 90% of devices hold only a legacy static row, so
  with the filter open a dormant user (no connection since the floor) cannot be DMed
  (`peer-has-no-device`) or is left out of a group with no pending row. While the marker is shut NO group is
  marked, so that legacy package would have joined fine: the refusal serves nothing.
- **It republishes nothing.** The republish comes from the client: `remintLegacyOneTimePool` on connect and
  the fallback rotation, with or without the filter. Opening it does not speed the census down, which
  falls by itself as devices reconnect and packages expire (84 days).
- **So the switch is safe to open only together with the marker, or after the bulk claim serves a legacy
  package while the marker is shut.** The `it.failing` test in `devices.controller.kind-filter.spec.ts`
  names that cost: it starts passing when that behaviour exists. The switch does not depend on it
  (nothing stops a flip), so whoever flips reads this section first.
- **Measuring** (before, after, and the census's natural fall): `tools/read-only-sql/key-package-kind-served.sql`
  (one read-only query, served rows per table as `new` / `old` / `unreadable`, revoked devices left out,
  verified against a real PostgreSQL) and the exact per-row census `tools/key-package-kind-census/`; the
  two should agree up to the approximations above.

## The server never hands out a package a marked group would refuse (decision 2)

**The switch is `KEY_PACKAGE_KIND_FILTER` (2027-01-01), a server environment variable, off by default:**
only `1` opens it (`keyPackageKindFilterEnabled`), the compose default is `0`, and chat-delivery logs
`[KP] conversation-kind filter mode=on|off` at boot. It is a GitHub variable of the `development` /
`production` environment (`var:` row of `env-manifest.tsv`: `gh variable set KEY_PACKAGE_KIND_FILTER
--env <environment> --body 1`, then a deploy), so unsetting it and deploying turns it back. Nothing is
deleted either way. It replaces the compile-time constant, which only a pull request could flip; the
client's `CONVERSATION_KIND_MARKER_OPEN` stays a constant.
`readLeafExtensionTypes` walks the clear prefix of a published KeyPackage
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
- Off, every branch above is the old behaviour (pinned in `devices.controller.kind-filter.spec.ts`, and the
  switch's default in `key-package-kind.spec.ts`).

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
