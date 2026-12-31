# A late commit is not refused for a lifetime that ended since

Production 1.12.4, 2026-12-31: a member's web client sat for ever at epoch 1 of a group whose
traffic was at epochs 2-3, so the conversation showed empty.

## What the log said

`process_welcome` (a rejoin, epoch 1), then for each queued message `Gap detected: msg_epoch=3 >
group_epoch=1`, then `MLS decryption failed at exactly its own epoch ... msg_epoch=1 group_epoch=1
err=ValidationError(KeyPackageVerifyError(LifetimeError(Expired { not_after, now })))`, `replay
stopped at epoch 1`, `replayed 0 commit(s), epoch 1->1 (target 3)`, and 63 `epoch gap` retries.
`not_after` was about 42 minutes before `now`.

## Root cause

The epoch-1 commit ADDS a member. Its KeyPackage was valid when the committer made the commit and
had elapsed by the time this member processed the commit. openmls 0.9 re-validates the lifetime of
every KeyPackage an Add proposal carries against the RECEIVER's clock, in two places:

- `KeyPackageIn::validate`, called from `AddProposalIn::validate` when the proposal is read out of
  the commit (the error above);
- `PublicGroup::validate_add_proposals` -> `validate_leaf_node` (valn0202), which "always validates
  the lifetime".

So every member who reads that commit after the package's `not_after` is refused it, as a
same-epoch refusal (nothing can heal it), and the epochs after it are unreachable. It hits any late
reader: an offline tab, a push catch-up, a rejoin, a device that was off for a day. The wider the
lifetime margin the committer had left (a last-resort package republished at half its 84-day life
can still be admitted with weeks to run), the later a reader can be; it only ever needs one reader
later than `not_after`.

## Where the check belongs (RFC 9420 7.3, 10.1, 12.2)

The lifetime says until when KeyPackage material may be USED to add its owner. That is a decision
for the party who adds it, taken once, at admission. A commit the group has already accepted is a
fact of the group: a receiver re-taking the decision on a later clock cannot change what the group
did, it can only strand the receiver. RFC 7.3 already recommends, and openmls#1810 concedes, the
same relaxation for ratchet trees; `join_by_external_commit` and `process_welcome` skip the check
since 2026-09-11 ([mls-protocol](mls-protocol.md#the-84-day-lifetime-outlives-the-device)). This
page is the third door of the same rule: the Add proposal read out of a commit.

## The fix

openmls 0.9.2 is vendored in `frontend/mls-core/patches/openmls` (`[patch.crates-io]` in
`mls-core`, `mls-wasm` and `src-tauri`, so web, native and the tests all build the same crate).
Three `CANARI PATCH` hunks, receiving side only:

- `KeyPackageIn::validate_with_lifetime_check(.., false)`: the lifetime WINDOW is skipped;
  signatures, version, extensions and "has a lifetime at all" are still enforced. The public
  `KeyPackageIn::validate` is unchanged.
- `AddProposalIn::validate` uses it.
- `validate_add_proposals` calls `validate_leaf_node_inner(.., Skip)`.

**Admission is untouched and is the only gate**: every `add_members*` path in `mls-core` validates
each package with `KeyPackageIn::validate` first and reports an elapsed or not-yet-valid one by
index in `skipped` (`members.rs`). The patched check is also reached on the committer side:
`validate_add_proposals` runs when a commit is built (`commit_builder.rs`, the proposal store is
consumed by default), so a stored by-reference Add whose package has since elapsed can be swept
into an honest commit unchecked. That gains an attacker nothing beyond committing the package
himself (a ghost leaf for a package he holds), and admission is unchanged: the `members.rs` add
paths call the public validate, which still refuses an elapsed package.

Pinned by `mls-core/tests/expired_leaf_in_tree.rs`
(`a_member_processing_a_late_add_commit_is_not_refused_for_a_lifetime_that_ended_since`): bob joins,
alice adds a package valid for two seconds, bob reads the commit after it elapsed. Without the
patch it fails with the production error (`LifetimeError(Expired)`, same-epoch refusal); with it
bob reaches alice's epoch. `admission_still_refuses_an_already_elapsed_key_package` pins the other
half.

## The stuck member

No rejoin is needed once the fix is in the build: the commits are on the server and the gap path
(`[GAP] replay`) fetches and applies them in order; it failed only on the refused commit. The next
reconcile of the group (open, focus, queued message) replays epochs 1->3. Not read on a device
yet: [reading owed](../backlog.d/reading-owed-late-add-commit-lifetime.md), a web tab stuck on this
error loading the fixed build.

Native differs: a device that hit the refusal on 0.9.1 may have consumed the handshake generation
of that commit before failing, so its replay can hit `SecretReuseError` and wait for the stuck-gap
re-Welcome (rung 2) instead of recovering with no rejoin. The web client keeps no such state across
the failure and recovers by itself.

## Lifetimes and the window

Pool packages live 84 days (openmls default, `not_before` one hour back); a last-resort package is
republished once less than half remains. A short lifetime would widen the window, a long one
narrows it; with the receiver check gone the window no longer matters for correctness.

## Owed

The fork is not on the `vendored-upstream-report.sh` allowlist (it names `src-tauri/patches/<crate>`
with an exact pin): see the backlog entry `watch-the-vendored-openmls-fork`. Rebase by hand on an
upstream release, keeping the three hunks and the test.
