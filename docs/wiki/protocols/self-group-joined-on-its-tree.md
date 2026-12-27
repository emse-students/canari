# A group is "Mes notes" only if its tree says so (2026-12-26)

Owner principle: no (too much) trust in the server, and no added friction. Charter principles 1 (your
messages are yours) and 7 (simplicity). No key, no openmls state and no wire format is touched.

## The gap it closed

Every route into a typed-self row already ended on a tree read except one: a group this device does
NOT hold yet. Its pending "Mes notes" row is drawn from the server's `kind: 'self'` label plus the
server's own roster of the group (`ensureConversationForServerGroup`), and the recovery join
(`recovery.ts`) was then made on that row. Writes were safe (`confirmSelfRow` refuses a group not
held), but a forged `self` label on a foreign group would have made this device external-join it
before any tree existed to read, the moment the D1 self-join opens
([no-holder](mls-availability-no-holder.md)).

## What the join trusts now

The join reads the tree of the GroupInfo it is about to build its commit on (the `ratchet_tree`
extension of the served blob, the very bytes the commit consumes) and builds NOTHING unless every
leaf is this account's:

- Engine: `MlsManager::external_join_tree_identities` (mls-core `welcome.rs`, WASM
  `external_join_tree_identities`, Tauri `mls_external_join_tree_identities`) lists the credential
  identity of every leaf, in order, from the same parse as `external_join_standing`. An unreadable
  credential reads as the empty string, which names nobody. It changes no state.
- `externalJoin(groupId, { onlyThisUser: 'ask' })` (`BaseMlsService`) applies `treeIsOnlyUser` to that
  list BEFORE the door is read, so a foreign tree is never answered `further_device` or
  `no_leaf_of_user`: the outcome is `not_own_tree`. An unreadable tree is `build_failed`. Every attempt
  fetches a fresh base and reads again.
- `requestReAdd` passes `onlyThisUser` exactly when the server meta says `kind: 'self'`, on the first
  join and on the D1 self-join alike. On `not_own_tree` it re-types the row as a group and saves it
  (`demoteSelfRow`, the same demotion `confirmSelfRow` uses), stops the recovery of it, logs at warn,
  and does not join again on the label for the session (`refusedAsNotOwnTree`, read at the top of `requestReAdd`, so the cadence costs no server read; cleared with the
  cooldowns at login).

So the label decides nothing: with the door shut or open, a group is joined as "Mes notes" only on a
tree whose signed credentials all name this account. The pending row itself is still drawn from the label and
roster (it is what lets the join happen at all); it is demoted the moment the tree contradicts it.

## Limits

- A credential names an identity; it does not prove the device is the account's. A hostile server could
  mint a basic credential named `victim:devX` with a key it holds, so the check refuses a foreign
  NAME and cannot refuse a forged own name. Closing that needs the leaf keys compared with the
  local record (next point).
- The check compares leaf IDENTITIES (`userId:deviceId`, inside the signed credential), not their keys
  against the local record of [own-device fingerprints](own-device-fingerprints.md): that needs the
  leaf signature keys out of the engine, and a device of this account that a member's commit added is
  already judged by the new-device alert. Not built; add it only if a measurement asks.
- A join that asks for the check never takes the answer of an in-flight join of the same group that
  did not (`externalJoin` waits it out, then joins with the check).
- The tree of a served GroupInfo is read unverified, like `external_join_standing`: it decides only
  whether an honest device builds a commit; OpenMLS verifies the commit itself.
- A Welcome installs a group by its own tree check (`directTreeVerdict`, `confirmSelfRow`), unchanged.

Tests: `external_join_tree_identities.rs` (engine), `BaseMlsService.externalJoin.test.ts` (the refusal,
its order before the door, the retry read, the unreadable tree, the join that did not ask),
`recovery.test.ts` (the demotion, no second attempt, the D1 path, an ordinary group never asks).
