# VSS security model - the mechanisms

Part of [the VSS security model](../vss-security-model.md). Each section says WHAT holds, WHERE the code is
and WHICH page is the specification. Nothing here restates a format byte for byte:
[vss-dossiers](../protocols/vss-dossiers.md) is the only copy of that.

Where the code lives: `frontend/mls-core/src/vss/` (the rules, the only implementation a client trusts),
`frontend/mls-wasm/src/vss.rs` (depositor bindings), `frontend/src-tauri/src/commands/vss.rs` and
`bound_key.rs` (the referent's native side), `frontend/src/lib/vss/` (the WebView side),
`apps/social-service/src/vss/` (the server, which holds a SECOND copy of the rules and no key).

## Encryption of a dossier and its attachments

- **Primitives** (`mls-core/src/vss/keys.rs`): Ed25519 with strict verification, HPKE (X25519, HKDF-SHA-256,
  AES-128-GCM) for each seal, XChaCha20-Poly1305 with a fresh random 24-byte nonce for content, HKDF-SHA-256,
  SHA-256. One Rust implementation serves web and phones.
- **One key per dossier generation**: 32 random bytes, sealed by HPKE to exactly the owed readers. Every
  key is published with a commitment, and a reader refuses a key that does not match it.
- **A dossier is a signed, hash-chained log**; the signature covers the header, and the header (dossier,
  chain head quoted, author, generation) is the associated data of the ciphertext, so no entry can be moved
  or replayed elsewhere. An entry that breaks a rule is VOID and never fatal; rules are frozen per label.
- **The server holds ciphertext and judges only structure** (`apps/social-service/src/vss/vss-dossier.ts`,
  `vss-chain.ts`): no key, no decryption.
- **Attachments**: a key per file, chunks of 512 KiB padded to a size class, each chunk authenticated with
  its file id, index and count; the key, name, type and hash are inside the sealed report. Metadata of a
  picture is stripped on the device by re-encoding. Spec: [vss-attachments](../protocols/vss-attachments.md);
  server rules `vss-blobs.ts`.
- **Padding and sizes**: plaintexts padded to 1, 4, 16, 64 KiB then multiples of 64; a seal is exactly 80 bytes.
- **Rekeying**: a removed referent or an excluded one changes the key before anything more is written. See below.

## The referent chain

The weak point of "encrypted to the referents" is the LIST of referents: a server that answers "here are the
keys" could add its own. So the roster is a signed chain (`mls-core/src/vss/chain.rs`), judged by every app.

- **Root** signs the genesis (the scheme's name, demonstration flag, creating administrator, root account and
  device). An administrator creates the row and is never a member.
- **Strong acts** (adding a device for another account, removing referents, succeeding the root) need the root
  alone or TWO distinct confirmed referents (propose then approve). A proposal works once, dies with the
  phone that made it, and dies when any strong action took effect since.
- **A new device consents** by signing its own card; an id is never reused; an account cannot be added twice.
- **Dead keys**: the seven low-order X25519 points are void (`mls-core/tests/fixtures/vss-dead-keys.txt`), since
  one such device would make every seal fail.
- **Owed readers** are a pure function of the chain head and the log's exclusions, with vouchers: an excluded
  person gains nothing by coopting a friend or adding a phone in a colleague's name. The depositor can keep
  specific devices they were shown.
- **Server copy**: the server judges the same rules in the same transaction so a referent cannot hide a key
  from colleagues; it accepts an entry only if it quotes the CURRENT chain head. Both copies are kept equal by
  shared vectors (`mls-core/tests/fixtures/vss-vectors.txt`, `vss-story.txt`, life and notes variants).
- **Memory**: a client keeps the signed chain and refuses a shorter or diverging one; a restored server is
  handed back what it lost (`restore` routes).

## Device keys

Referent keys exist only in the phone apps. The device secret (32 random bytes) is derived into the signing
and sealing pairs by HKDF (`referent.rs`, salt `canari-vss-referent-v1`).

- **Bound to the owner's presence** (`frontend/src-tauri/src/bound_key.rs`): Android wraps it under a Keystore
  key usable for ONE operation and only through the biometric sheet (`CryptoObject`); iOS keeps ONE Keychain
  item `.userPresence` + `WhenPasscodeSetThisDeviceOnly`. There is no unattended copy: a copy of the app's
  files, or a phone unlocked once since boot, opens nothing.
- **Limits stated**: the Android key lives in the TEE, not StrongBox; a phone with no screen lock cannot hold
  one (`device-unsecured`); a new fingerprint does not invalidate it (the phone's code opens it anyway).
- **The door**: biometric sheet at every entry; the space closes when left or backgrounded and the key is
  dropped from native memory (`vss_referent_lock`); no app-switcher preview (`FLAG_SECURE`, an opaque cover on
  iOS). A release build refuses to mint a key outside a phone (`commands/vss.rs`, `cfg!(any(android, ios))` or
  debug assertions only).
- **Refusals told apart by typed answers**, never by prose: only the keystore's own word that nothing is there
  offers to start again (which wipes); a lockout says try later. Table `decide` in `commands/vss.rs`.
- **Real hardware reading** of this path: [bench reading 2026-12-19](../vss-referents-space.md#bench-reading-2026-12-19),
  with two cells NOT read (a new fingerprint on Android; turning the passcode off on iOS).
- **Web**: the space refuses to open in a browser. #5224 (decided, not shipped) would add a passkey-wrapped
  PC key with the risks listed in [the model page](../vss-security-model.md#threat-model).

## Cooptation face to face, and the memory of a head

The server relays no newcomer key. Two QR codes pass between screens: the INVITATION (scheme, chain length,
head) on the referent's screen, and the newcomer's CARD, which the referent scans and signs. For a lost phone
BOTH signers scan the card. **A referent phone keeps no chain on the server's word alone**: the first chain it
keeps must contain a head learned elsewhere (the invitation, or its own genesis), else `not-anchored`.
Spec: [vss-referent-devices](../protocols/vss-referent-devices.md). A scheme's root coopts a second referent
before real dossiers, so a reinstalled phone can be re-anchored.

## Pins compiled into releases, and the verification code

A dispositif open to REAL deposits is listed in `SCHEME_PINS` (`frontend/src/lib/vss/pins.ts`): the genesis
hash and a checkpoint (length and hash) of its chain. An app refuses a chain that does not contain both
(`check_pin`, `chain.rs`; test `a_pin_refuses_another_genesis_a_rollback_and_a_fork`). Without a pin only a scheme
whose genesis says demonstration takes deposits. A pin is compared with the root's own screen before it is
written, never copied from the server. Status: the map is empty today; the procedure, the fingerprint screen,
the `tools/vss-pin/pin.mjs` tool (refuses to write without `--confirmed-on-the-root-phone`) and the
`pinText.ts` fingerprint are **decided and not shipped (#5225)**.

## The anonymous path and the follow-up code

- **Code**: 130 random bits (26 Crockford base32 characters plus a check symbol); HKDF (salt
  `canari-vss-code-v1`) gives a locator, an access token (the server stores its SHA-256), a signing seed and an
  HPKE seed. It never enters a sealed or sent byte, a log or a URL; it travels in the BODY of requests; a wrong
  token and an unknown locator get one answer. It is never kept on the phone
  ([decision](../decisions/2026-12-19/vss-the-tracking-code-is-never-kept-on-the-phone.md)).
- **Routes** `/api/public/vss/`: no cookie, token, account header or app identifier, a separate HTTP client on
  phones, an unauthenticated channel even from the signed-in app. `VssEnabledGuard` also restricts them to the
  canonical host (below).
- **Proof of work** per deposit (`vss-work.ts`): 18 zero bits, one more per 30 reports filed that hour up to 24,
  bound to the hash of the very `open`; a wall at 500 reports an hour (`DEPOSITS_PER_HOUR`, counter in Redis).
- **Rotation of the code** (`rotate-depositor`) needs the old AND the new key, and a signature by the new key,
  so the server cannot present a dossier of its own making to somebody who comes back.

## Rekeying on departure, exclusion and handover

- Removing a referent: every dossier gets a `rekey` before anything more is written; any referent's app that
  meets a dossier with a reader no longer owed appends it. The removed phone wipes its key and memory.
- Excluding: the depositor's `exclude` entry names an account and is itself a rekey; exclusion is for ever and
  an excluded referent is answered as if the dossier did not exist (no row, no count, no push).
- A newcomer receives every past generation by `admit` (the handover walk), except dossiers that excluded them.
- The server also tells a device by an ANSWER to forget a dossier it no longer reads (`vss_dossier_revocations`).

## Retention, erase and export

Specs: [life cycle](../protocols/vss-life-cycle.md), [decision](../decisions/2026-12-19/vss-the-life-cycle-of-a-dossier.md).

- States are read from the signed log by the core and by the server's copy (`vss-life.ts`, `vss-life.service.ts`).
- Retention: default 5 years (1 to 30), taken from the form version the dossier was FILED under; a closure
  can only lengthen it; destruction week rounded LATER, never sooner. Erase: default 14 days (1 to 365), cancellable.
- **Daily sweep** `@Cron('15 4 * * *')`: deletes only when an ALLOWLIST of durable state says so (`deletableIn`),
  by compare-and-delete in one statement, one `try/catch` per dossier, errors logged by code only, and writes a
  tombstone in the same statement so phones learn of a destruction by an answer, never by an absence.
- **Export** to PDF only after a `consent` entry (one consent, one export), drawn on the referent's phone
  (`exportPdf.ts`), attachments never included; the `export-record` entry closes the consent.

## Activity push, content-free

`referent_activity` is a push-only category (`apps/social-service/src/push/notification-category.ts`); title
"New activity", body "Open the app to see it", composed on the device from a content key; no payload field says
"vss", "report" or "referent" (`push-content.spec.ts`). It is sent after the transaction commits, for a new
deposit or a message only, never awaited by the request, with the `untraced` flag so the delivery layer writes
no line on success (`vss-activity.ts`). An anonymous dossier has NO push (a push token names the account).
Today the category is opt-in, off by default; #5225 (decided, not shipped) makes it on by default for a referent
who never chose.

## Access-log exemption and traces

- Canari's nginx writes no access line for these routes and no content-hashed chunk, and redacts a referer on
  `/vss` (`infrastructure/local/Dockerfile.frontend`, held by `.github/scripts/tests/access-log-redaction.test.mjs`).
- The app's log hides every `/vss` path and keeps these lines at debug only (`frontend/src/lib/utils/appLogRedact.ts`).
- A server error line carries a code, never a dossier, scheme or path. Rows carry the ISO week only.
- **The hosting layer's proxy is outside this repository** and still logs: the open gap on
  [the model page](../vss-security-model.md#not-defended-stated-plainly).

## Deploy switch and host guard

`VSS_ENABLED` (`infrastructure/deploy/env-manifest.tsv`, `literal:true` on both estates since 1.12.1): any value
but exactly `true` makes every route a 404. `VssEnabledGuard` (`vss-enabled.guard.ts`) is declared BEFORE the
auth guard so a closed estate answers everybody alike, and answers a 404 on any host but `FRONTEND_URL`'s, because
the legacy names cross a third-party edge that would read a report in clear; a `FRONTEND_URL` that does not parse
is a 503 logged for the operator, never an open door. Decision:
[switched on without a scheme](../decisions/2026-12-19/vss-switched-on-in-production-without-a-scheme.md).
