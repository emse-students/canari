# MLS post-quantum migration plan

**Purpose.** The plan to move Canari's MLS groups to a hybrid post-quantum ciphersuite. **Nothing here is built** (owner, 2027-01-01: prepare the plan, build nothing).
This page is a deliberate exception to "no plans on a reference page"
([documentation standard](../documentation-standard.md)). When a stage ships, move its facts to [mls-protocol](mls-protocol.md) and delete them here.

External facts were read on 2027-01-01: **re-read them before starting.**

## Why

- The threat is **record now, decrypt later**: whoever copies ciphertext today (a database dump, a network
  tap) can open it if X25519 falls. Charter principle 1 ([principes](../../principes.md)).
- [NIST's transition page](https://csrc.nist.gov/projects/crypto-transitions) (updated 2026-12-30): curves
  under 384 bits, Ed25519 included, are deprecated now and disallowed after 2027-12-31 except for legacy use.
  Canari is not bound by it.
- **Nothing sent before a conversation moves is ever protected**, re-sent history included.

## What is asymmetric today

Every group uses `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` (`0x0001`), hard-coded in
`frontend/mls-core/src/group.rs` and `state.rs` (openmls 0.9.2, `openmls_rust_crypto` 0.6.0).

| Use | Where | Moves with |
| --- | --- | --- |
| DMs, group chats, "Mes notes", community and private-salon key groups | `mls-core`, through WASM (`mls-wasm`) and Tauri (`src-tauri/src/commands/mls.rs`, `mobile/background.rs`) | stages 2 to 4 |
| Graine seeds, media keys, call keys (MLS exporter), anything else carried in an MLS frame | [channel encryption](channel-encryption.md) | the group that carries them (symmetric otherwise) |
| Sealed history answers (HPKE, one ephemeral pair per ask) | `mls-core/src/history_seal.rs` | stage 6 |
| VSS dossiers and referent devices (HPKE X25519, stored long term) | `mls-core/src/vss/`, [dossiers](vss-dossiers.md) | stage 6 |
| Signatures (leaves, commits, VSS chain, authorship) | Ed25519 | stage 5 |

Not checked: the TLS edge and the identity provider.

## The suite and its code point

Target: `MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519`
([draft-ietf-mls-pq-ciphersuites](https://datatracker.ietf.org/doc/draft-ietf-mls-pq-ciphersuites/)):
X-Wing KEM (ML-KEM-768 + X25519, HPKE KEM `0x647a`), same AEAD, hash and signature as today. It gives
post-quantum confidentiality, not post-quantum authenticity.

Draft revision 09 (2026-12-23) was in IESG evaluation (telechat 2027-01-07) and proposes **`0x0010`**.

| openmls | Code point of this suite | Use it? |
| --- | --- | --- |
| 0.9.2 (ours) | provisional `0x004F`, behind feature `draft-ietf-mls-pq-ciphersuites` | **Never.** 0.10.0 changed the X-Wing key derivation: groups and key packages made by 0.9.x do not interoperate |
| 0.10.0 | `0x004F`, new derivation | Never in production: the code point changes next |
| after 0.10.0 (changelog "Unreleased", #2354) | `0x0010` | The first release to build on |

`0x004D` in openmls is **not** this suite: it is the older ChaCha20-Poly1305 X-Wing entry.

**Switching later.** Changing the code point after groups exist is a second migration. Do not create a persistent group on the suite until an openmls release carries the code
point the RFC or IANA registry assigns. If it must change anyway, it is stage 4 again, which is why stage 4
is written to be repeatable (the generation number below).

## Stage 0 - upgrade openmls (no behaviour change)

Needed first. From the [openmls changelog](https://github.com/openmls/openmls/blob/main/CHANGELOG.md):

- `Capabilities` no longer carries default ciphersuite and credential lists (0.10.0).
  `conversation_kind::leaf_capabilities` passes `None` today: set the lists explicitly
  (`Capabilities::for_provider`, narrowed to the suites this build really joins).
- Export functions return a new secret type, MSRV is Rust 1.94, the next release removes `OpenMlsRand` and
  adds a required storage-provider method.
- 0.10.0 implements **ReInit** (`propose_reinit`, `build_reinit`, `build_from_reinit`); 0.9.2 does not.
- **Open:** whether a state blob written by 0.9.2 loads unchanged. Prove it with saved fixtures for every
  platform (extend `mls-core/tests/cross_version_state.rs`) before anything ships. A state that does not
  load loses every conversation.

## Stage 1 - feasibility spike

**Provider.** No change of provider is needed. `openmls_rust_crypto` implements the suite through
`hpke-rs-rust-crypto` (crates `x-wing` and `ml-kem`), which 0.6.0 already compiles
(`frontend/mls-wasm/Cargo.lock`). `libcrux-ml-kem` in that lock file is listed for the libcrux backend of
`hpke-rs`, which we do not use. Enabling the feature on `openmls` and on `openmls_rust_crypto` should be
enough; **nobody has compiled it**.

To prove, in order:

1. `mls-wasm` builds for `wasm32-unknown-unknown`; `src-tauri` builds for Android (all ABIs), iOS and desktop
   (`src-tauri/Cargo.lock` is separate). Record the WASM size delta.
2. A `0x0001` group and a hybrid group coexist in one `MlsManager`, same Ed25519 identity key: create, add,
   Welcome, external join, commit, application message, save, reload.
3. Sizes. Computed from the primitive sizes (public key 32 -> 1216 bytes, KEM output 32 -> 1120), **not
   measured**:

| Object | Extra bytes |
| --- | --- |
| one key package (init key and leaf key) | about 2.4 KB (pool of 50: about 120 KB before base64) |
| ratchet tree in a Welcome and in the stored GroupInfo | about 1.2 KB per public key, up to 2 keys per device leaf |
| each path-secret ciphertext in a commit, each Welcome recipient | about 1.1 KB |
| application messages | none (symmetric, Ed25519 signature) |

4. The stored state. Bundles are JSON-serialised by the memory storage, so each stored key package grows by
   far more than its wire delta (1 936 bytes today, [pool](key-package-pool.md)). Weigh it with
   `tests/state_weight.rs`, then time `load_or_create`, save and unlock on the Mi 9T.
5. Timing on the Mi 9T (release APK) and in a browser on the same phone: 50 key packages, a commit and a
   Welcome at 2, 50 and 300 leaves, a background Welcome from a killed app. Extend
   `mls-core/benches/mls_perf.rs`; compare with [reference values](../device-reference-values.md).
6. Transport ceilings against the largest real tree: the 10 MB body parser of `chat-delivery-service`, the
   8 MiB client budget ([host WAF](../infrastructure/host-waf-body-limit.md)), the 1 MiB pending page
   (`PENDING_PAGE_MAX_BYTES`), and `queued_message` storage, which multiplies every frame by its recipient
   seats.

**Gate to stage 2:** all targets build, no ceiling is reached at ten times the largest real group, and the
Mi 9T background path stays within budget.

## Stage 2 - every client can, nobody does

A key package is for **one** ciphersuite. "Supporting" the new suite therefore means two things:

- **Capability:** each leaf lists both suites. Existing leaves do not change by themselves: they change on a
  self-update ([periodic leaf refresh](mls-protocol.md#the-periodic-leaf-refresh)) with explicit
  capabilities.
- **Key packages:** each device publishes a last-resort and a one-time pool **per suite**.

Client: a suite parameter through key package generation (`build_key_package`), the pool refill and
reconciliation ([pool](key-package-pool.md)), Welcome processing, and external join (the GroupInfo names its
suite). The provider's `supports` answers, not a constant.

Server (`apps/chat-delivery-service`, a migration):

- A `cipherSuite` on `key_package` and `one_time_key_package`, read by the server from the bytes
  (`version u16 || cipher_suite u16`, as `utils/key-package-leaf.ts` already walks them), never trusted from
  the body. `key_package` is unique on `(userId, deviceId)`: the key gains the suite.
- Publish, claim, delete and count routes take the suite; a request without it means `0x0001` (old clients).
- **A claim never drops a device for lacking the new suite.** The conversation-kind filter showed why: the
  bulk claim silently removes a refused device from a new group
  ([kind filter](key-package-pool-kind-filter.md)).
- Check `readMlsVarint` and the GroupInfo tree walkers (`utils/mls-group-info.ts`) against hybrid fixtures.

Old clients must never be handed a hybrid Welcome,
key package or GroupInfo. Raise `minClientVersion` past the first release that can join
([the floor rule](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)),
then wait for pools to turn over (84-day lifetime). The floor proves nothing about a device that
never reconnects; the census does.

**Census, server side, no new telemetry.** Count devices by the suites of their served key packages (the
shape of `tools/key-package-kind-census/`), and groups by the suite in `mls_group_info.groupInfo` (the
GroupContext carries `cipher_suite`). Counts only, no identifiers.

## Stage 3 - new conversations on the new suite

A server setting (the shape of `calls_mode`, off by default) names the suite for new groups; the client
reads it, so it can be switched off without a release. The creator claims hybrid key packages for every
device first.

**A device without one** is neither dropped nor a silent downgrade. Decide by member: every
account has at least one capable device -> create hybrid, and the other devices stay owed until they update
(the normal add path admits them later); an account with none -> create on `0x0001`, log it at warn, and
count it. Stage 3 is judged on that count.

The [conversation-kind marker](conversation-kind-marker.md) is independent of the suite. Short-lived groups
follow the setting.

## Stage 4 - move existing conversations

MLS cannot change a group's suite: a successor group, and a new key package from **every member**.

| | ReInit (RFC 9420 11.2), openmls 0.10 | Successor made by Canari (a new group plus an app notice) |
| --- | --- | --- |
| "This conversation moved" | A commit in the old group: signed by a member, ordered by the epoch gate, then the old group is inactive | A message we invent; two devices can create two successors |
| Continuity | Welcome carries a resumption PSK of the old group; joiners check the member set | Nothing ties the two |
| A device that missed it | Cannot use `build_from_reinit` without the old group's final state; takes an external join | Same external join |
| Missing hybrid key package | Default check wants the same member set as before | Free to leave a device out |

**Recommended: ReInit.** It needs no election of our own. Do not disable
`check_members`; instead do not start until every leaf in the tree has a hybrid package (abandoned leaves
are removed first by the existing collectors). A conversation that cannot meet this waits and is counted.

**The move, one conversation at a time.** An online member, switch open and precondition true:
commits ReInit -> builds the successor (`build_reinit`) -> submits its first commit, Welcome and GroupInfo.
Each step must be resumable by **any** member from durable state: a creator that dies after the ReInit
commit leaves a frozen group. The server records "ReInit committed, successor not yet published"; another
member takes it over under the server's add lock. No timer decides (see CLAUDE.md, termination from proof).

**Identity of the conversation.** The `dm_groups.id` is today also the MLS group id, the local
conversation key and the key of history, membership intervals, media and notification settings. Keep it.
The successor gets a **new MLS group id** and the server row gains a **generation** and the current MLS id:
the epoch restarts at 0, so every ordering becomes `(generation, epoch)`. A new `dm_groups` row is rejected
(it would split all of the above); reusing the MLS id is rejected (`forgotten_group_min_epochs` and late
frames compare bare epochs). The spike must list every place that assumes `MLS group id == conversation id`.

**What breaks if the generation is forgotten.** Each is a task with a test:

| State keyed by group and epoch | Needed |
| --- | --- |
| `activeEpoch`, commit log, commit gate, queued frames, stored GroupInfo | carry the generation; old-generation commits refused with a typed answer |
| History floor per seat (`admittedByBaseEpoch`, `historyskip`) and the history stream | old rows never served against the new floor, or devices chase unreadable frames for ever ([history](history-reconciliation.md)) |
| Client `joined_epochs` ("predates my join") | a migrated device is **not** a newcomer |
| Membership intervals and arrival windows | unchanged: keyed by conversation |
| `held_kinds` (marker), admission policy, device pins and sightings | copied to the successor; a successor with another marker is refused |
| Pending submissions, owed Welcomes, pending external joins of the old group | discarded or replayed on the successor, never left to retry |
| Messages written while offline (outbox) | re-encrypted in the successor |

**History** stays in each device's local store under the same conversation; the state comparison and the
authorship signatures (same identity key) are unchanged.

**Who may do it.** A client takes a ReInit only towards the hybrid suite, with the same marker. Any other
ReInit is refused like a marker rewrite. The server validates the frame shape and that it holds no other
proposal.

**Offline and stranded devices.** Late pending Welcomes of the old group are dropped by generation. A device
that comes back later learns the new generation from the group list, forgets the old group **after**
draining its queued old frames, then joins by Welcome or external commit (the
[recovery ladder](mls-recovery-ladder.md), unchanged). A device whose app is too old is below the floor. The
background paths (Android and iOS wake, `process_welcome_background_with_key`) must recognise a resuming
Welcome: either complete it or leave it queued for the foreground, never consume it and fail.

**Community and private-salon key groups** migrate the same way. After each
move, **rotate every sender's seed**: old seeds, and all content under them, stay exposed. Long-lived keys
carried in MLS frames ([sealed names](sealed-names.md), sealed pictures and nicknames) deserve the same
question.

**Order:** test accounts on dev; "Mes notes"; DMs; group chats; key groups last (their loss blinds a whole
community). Rate-limit the moves per device.

## Stage 5 - signatures

Ed25519 stays. A signature broken in the future does not open anything recorded today; forging needs a
quantum computer at the time of use, whereas decryption works on old copies. ML-DSA (FIPS 204; suites
`0x0020` to `0x0022` in the draft) also costs far more per message: every frame is signed and ML-DSA-44
signatures are about 2.4 KB against 64 bytes. It needs a new identity key per device, which touches device
pins, fingerprints, [own-device fingerprints](own-device-fingerprints.md), message authorship and the VSS
chain. Treat it as a separate chantier once the hybrid move is complete. NIST's 2027 date covers Ed25519:
say so to anyone who asks, rather than claiming compliance.

## Stage 6 - VSS and history sealing

**VSS is the most valuable target** (testimony kept on the server), independent of MLS. On 2027-01-01 no real scheme existed ([first scheme](../vss-first-scheme.md)): **changing its KEM
before the first real deposit is far cheaper than after.** Replace DHKEM X25519 with X-Wing for dossier
seals and referent devices: a new device card and chain entry version (the 32-byte HPKE key is fixed in
`vss/chain.rs`, `vss/codec.rs` and social-service's `vss-codec.ts`, `vss-chain.ts`, `vss-dossier.ts`), the
dead-key check revisited, re-enrolled referents, existing seals re-sealed by a referent who can open them.
The depositor's web page gets it through the same WASM. It does not need the MLS code point, only the KEM.

**History sealing** is lowest priority: the seal travels inside an MLS frame, so a hybrid group already
protects it from an outsider. Then move `CONFIG` to X-Wing with `HISTORY_SEAL_VERSION = 2`.

## Stage 7 - refuse the old suite

When the census reads zero `0x0001` groups and key packages for a long enough window (the owner's call;
dormant accounts will not reach zero by themselves, so decide what happens to them):

1. Clients stop publishing `0x0001` key packages.
2. The server accepts only an allowlist of suites on publish, commit and GroupInfo, with a typed refusal.
3. Clients refuse to create, join or ReInit into anything else; the old code paths are removed
   ([legacy compatibility](../legacy-compatibility.md) gets the dated row at step 1).

## Risks and rollback

| Risk | Guard |
| --- | --- |
| A conversation frozen by a half-done ReInit | resumable by any member; a server report of ReInit without successor, alerting at any non-zero age |
| State blob unreadable after the openmls upgrade | fixtures in stage 0; the previous reader ships in the same commit |
| Upstream or draft changes the suite again | no persistent group before a stable code point |
| Large frames (links, wake limits, storage) | stage 1 ceilings; re-measure per stage |
| A new post-quantum implementation has a flaw | the hybrid keeps X25519: breaking it needs both. Never deploy ML-KEM alone |
| Two members migrate at once | the ReInit commit is gated by epoch like any commit; one wins |

**Rollback.** Stages 0 to 2: a normal revert (a published hybrid key package is inert). Stage 3: switch off;
existing hybrid groups keep working. Stage 4: switch off stops new moves; **a moved conversation does not
move back**, and no later build may drop the suite or lower the floor below the first that joins it. Fix
forward.

## Tests and readings

Rust: both suites side by side; ReInit create, join, resume by another member, refusal of a
wrong suite or marker; 0.9.2 state fixtures. Server (jest): suite parsing, per-suite claims, generation in
the commit gate and history routes. Every guard proven by a mutation.

Rig scenarios ([harness](../../../tools/cross-client-harness/README.md), web + Mi 9T + iPhone, on dev):

1. Move a DM with both sides online; then a group of three with one offline across the move.
2. Send from the offline device before it learns of the move: the message arrives once.
3. Kill the migrating client between ReInit and successor: another finishes it.
4. A device with lost state rejoins a moved conversation; a brand-new device joins it.
5. A killed phone receives the Welcome and the first message by push.
6. A key group moves: salon messages, seed requests and a newcomer still work.
7. A build below the floor is bounced, never shown a broken conversation.

Readings: the Mi 9T timings (stage 1), the census before stages 3, 4 and 7, server size and storage a week
after each switch.

## Rough size

A judgement for one developer who knows the MLS layer.

| Stage | Work | Waiting |
| --- | --- | --- |
| 0 openmls upgrade | 2 to 3 weeks | an upstream release |
| 1 spike | 1 week | - |
| 2 capability | 2 to 3 weeks | floor raised, then up to 84 days of pool turnover |
| 3 new groups | 1 week | one stable cycle of observation |
| 4 migration | **6 to 10 weeks**, most of it tests and failure paths | until the census stalls |
| 5 signatures | not sized | separate chantier |
| 6 VSS, history | 2 to 3 weeks | - |
| 7 refusal | 1 week | the census |
