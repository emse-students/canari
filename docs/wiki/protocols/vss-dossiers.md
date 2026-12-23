# VSS dossiers - the cryptographic design (v3, 2026-12-17)

**Status: the core, the server, the depositor's side and the referents' space are built (slices 1, 2 and 3a).** What the scheme is for, and every product decision:
[vss-reporting](../vss-reporting.md). This page is the only copy of HOW a dossier is sealed, who can
open it, and what the server still learns. v3 answers three deep reviews, the last one of the code.

**Specified here and NOT built yet**: any real pin, and showing each side the last entry the other had seen. The files of a report: [vss-attachments](vss-attachments.md); the referents' notes: [vss-notes](vss-notes.md).

**The adversaries**: a server under somebody else's control, which reads and rewrites every row,
answers what it likes and sees every request; a malicious or departed referent; a thief with a
referent's unlocked phone; somebody coercing the depositor.

## Why a dossier is NOT an MLS group

The first design (2026-12-15) said "one MLS group per dossier". It was refused on reading what
Canari measured about MLS ([dm-vs-community-encryption](dm-vs-community-encryption.md)):

| What a dossier must do | MLS | A dossier key |
| --- | --- | --- |
| A new referent reads the WHOLE past | never: epoch keys are deleted; a peer must re-send every message | re-seal the dossier's keys to them: a few hundred bytes |
| An anonymous depositor comes back with a CODE, on any device | impossible: the state is on the lost device | the code derives the keys that open the dossier |
| A reader absent for weeks | must replay every commit in order | reads the log |
| Forward secrecy | yes, and it is exactly what the first two rows must defeat | no |

Forward secrecy is given up, and the product had already given it up: the referents keep the readable
history for years. Two other things MLS gave are rebuilt below: agreement on WHO is a reader at each
point (the quoted chain head) and on WHICH key was handed out (the commitment).

## Primitives

Ed25519 with strict verification, HPKE (X25519, HKDF-SHA-256, AES-128-GCM) with its own `info`,
XChaCha20-Poly1305 for content with a fresh random 24-byte nonce per sealing, HKDF-SHA-256, SHA-256.
All are already in `mls-core`'s dependency tree. Everything is Rust, one implementation for the web
and the phones.

## Encoding

`lp(x)` is a 4-byte big-endian length then `x`; integers are big-endian; ids are their raw bytes;
account ids are UTF-8, lowercased. Every signed or hashed structure begins with `lp(label)`, so none
can be replayed as another, nor into MLS
([why](channel-encryption.md#212-the-v2-primitives-wp-g2-2---written-tested-wired-to-nothing)).

- An **entry** is `body || signature(64)`; the signature covers `body`; the entry's hash is SHA-256 of
  both. `body` carries the previous entry's hash, zeros for the first.
- **An entry that breaks a rule is VOID, never fatal**: it keeps its place in the hash chain and has
  no effect: it moves no head, raises no alarm, triggers no rekey. **The rules are frozen per label**: changing one needs a
  new version, or two app releases would disagree on who is a reader. Three cases stop the replay instead: a
  broken hash chain, an entry whose frame does not parse, and a type or version this build does not know
  ("update the app"). A client
  judges its own entry before sending it.
- **A signature is valid only if the STRICT verifier says so**: a public key or an R of small order is
  refused. OpenSSL accepts both, so the server checks them by hand; otherwise it would keep an entry
  every app ignores, and the two would disagree for ever on who is a reader.
- A **seal** is exactly 80 bytes (KEM output 32, key 32, tag 16), with no length before it. Any other size
  does not parse, so only a text can be large.
- A **head** is `(length, hash)`: the number of entries, and the hash of the last one.
- A plaintext is `lp(text)` then zeros up to its size class.
- **A writer that loses the race for a number starts again from the replayed state**: it decides again
  whether its intent still holds, then re-encrypts under a new nonce. Re-signing alone is forbidden.

## Keys

- **Referent device**: an Ed25519 pair (its public key IS the device's id) and an X25519 pair, minted
  for VSS alone. The phone stores ONE random 32-byte secret in its keystore (`vss_referent_<account>`)
  and derives both: HKDF-SHA-256 with the salt `canari-vss-referent-v1`, `info` `sign-seed` then
  `hpke-ikm` (`referent::device_keys`). Frozen like the rest: another derivation is another device. The secret is sealed under a random key held by the phone's secure hardware, which
  releases it only behind the user (no unattended copy, [vss-referents-space](../vss-referents-space.md#the-screens)), never
  one derived from a short code. **Referent keys exist only in the phone apps, and the referents'
  space refuses to open in a browser (planned: a PC joins as a reading, non-governing `web` device,
  [vss-referent-pc](vss-referent-pc.md); this sentence changes with its slice 4)**: the web app's JavaScript is served by the very server this
  design distrusts, and one trapped page would export the keys to every dossier.
- **Follow-up code**: 130 random bits as 26 Crockford base32 characters and one Crockford check
  symbol (the value mod 37). Input is uppercased, `O` read as 0, `I` and `L` as 1, separators dropped. The
  17 bytes (value left-aligned, six zero bits) are the HKDF input, with the salt `canari-vss-code-v1`
  and one `info` per output: `locator` (16 bytes), `access-token` (32, the server stores its SHA-256),
  `sign-seed` (32), `hpke-ikm` (32). Both modes have a code. It cannot be recovered, and the screen says
  so before sending. **It never enters a sealed or sent byte, a log or a URL.**
- **Dossier key**: 32 random bytes per GENERATION. Each is published with its commitment
  `SHA-256(lp("canari-vss-key-v1") || dossier || generation || key)`, and a reader refuses a key that does
  not match it, so everyone holds the same key or knows they do not.

## The referent chain

`body = lp("canari-vss-chain-v1") || dispositif(16) || seq(4) || prev(32) || device(32) || type(1) || lp(payload)`.

Two levels of authority. **Strong** means the root alone, or TWO distinct CONFIRMED referents: one
appends `propose(action)`, the other `approve(hash of that proposal)`, and the action is judged and
takes effect at the approval. A referent is **confirmed** when the root added or confirmed them, for
that period in post only: somebody who leaves and returns starts again.

**A proposal works once.** It is void at the approval if the phone that made it is no longer in post
(a thief's proposal dies with the stolen phone), if its author withdrew it, or if ANY strong action took
effect since it was made - its own included. Without that, an old approval would be a permanent single-person key.

**A new device consents, and its id is never reused.** Every entry adding a device carries that device's own
signature over `lp("canari-vss-device-v1") || dispositif || lp(account) || sign key || HPKE key || platform`.
An id seen before in the chain is void, and so is adding an account already in post.

**A sealing key must take a seal.** The seven low-order X25519 points (top bit ignored) make every HPKE seal
fail, so one such device in the list would stop every report. A device, an `open` or a `rotate-depositor`
bringing one is void. `vss-dead-keys.txt` holds both copies to it.

| Action | Authority |
| --- | --- |
| `genesis` (name, demonstration flag, creating administrator, root account, root device) | the root device, entry 0 |
| `add-referent` (account, first device) | any referent in post (cooptation) |
| `confirm-referent` | the root |
| `add-device`, `remove-device` of one's own, never the last | a device of that referent |
| `leave` | any referent but the root |
| `publish-form` (hash of the form, resources and acknowledgement) | any referent in post |
| `withdraw-proposal` | its proposer |
| `add-device` for another (the lost phone), `remove-referents` (one or several), `succeed-root` (to a referent in post) | **strong** |

- A single referent therefore cannot add a device in somebody's name, remove a colleague or take the
  root, and a puppet they coopted does not count as the second signature.
- After a succession the former root is a confirmed referent like another. The root cannot leave or be
  removed: it hands over first. If the root is gone and fewer than two confirmed referents remain, the
  chain cannot be repaired from inside, and a new pin is the recovery.
- Removing a referent shows whom they coopted and can remove them in the same act.
- Every device entry carries its platform, so a key claimed outside an app is visible to all.
- **Planned ([vss-referent-pc](vss-referent-pc.md))**: a new entry type 12 `add-own-web-device` is the only way a
  `web` device is admitted; every chain entry signed by a `web` device is void, and type 4, `add-referent` or
  `genesis` carrying a `web` card is void. Old cores answer update-required at type 12.

**Pins.** Each app release compiles, per dispositif open to real deposits, the genesis hash and a
**checkpoint**: the length and hash of the chain at that date. A chain that does not contain both is
refused. A pin is compared with the root's own screen before it enters the source, never copied from
the server. Without a pin only a dispositif whose GENESIS says demonstration accepts deposits, under a
banner. The checkpoint bounds a rollback to the INSTALLED release, and is how the right branch is chosen if a root
key is stolen.

**Cooptation is face to face**, by two QR codes and never through the server; a referent phone keeps no
chain on the server's word alone, and the journal names a referent only for an entry their device signed:
[vss-referent-devices](vss-referent-devices.md).

**Memory.** A client keeps the signed chain, not only its head: it refuses a shorter or diverging one,
and hands the missing entries back to a server restored from a backup (`.../restore`: a reader's
phone hands back any entry that continues the log, judged as when first kept, once per read). Dossier logs are kept the same
way, by the referents' apps and by the depositor's if they keep the dossier on their phone. A depositor who
keeps nothing still holds the chain while the page is open, and refuses one that does not go on from it.

## A dossier is one signed log

`body = lp("canari-vss-dossier-v1") || dispositif(16) || dossier(32) || seq(4) || prev(32) || chain length(4) || chain
hash(32) || author(32) || generation(4) || type(1) || lp(clear) || nonce(24) || lp(ciphertext)`.

Everything before `lp(ciphertext)` is the associated data. `dossier` is
`SHA-256(lp("canari-vss-dossier-id-v1") || depositor's public key)`, so a returning depositor refuses
any log but their own.

**The quoted chain head decides who was who.** Each entry names the chain state it was written under;
it never goes backwards along the log, and the author must be in post AT that head. A removed referent's
past entries stay valid, and nothing they sign after a later head is quoted is. A head LONGER than the reader's chain means "fetch the
rest"; a fork alarm is raised when the hash differs at a length the reader holds, or when the rest
cannot be had. Both are asked of current readers alone: a stranger's entry is void before its head is read. The honest server accepts an entry only if it quotes the CURRENT head, checked in the
same transaction as chain appends, so nothing new is sealed to somebody just removed.

**Owed readers** is a function of a chain head and the log's exclusions: the depositor, and every
device in post that is not BLOCKED for this dossier. It is defined on admissions, not on people:

- each device has **vouchers**: the devices that signed its admission (both, for a two-person act).
  When the root confirms a referent, it vouches for the devices that referent has then AND brought
  themselves, never for one others added in their name, NOR for one such a phone added after it. A
  referent may be confirmed again;
- a device is blocked if its account is excluded, or if it has vouchers and ALL of them are blocked.
  The genesis device has none and never receives any, whoever confirms its account: it would come to
  depend on them. A voucher who has left still counts, and each is judged as it stood at the
  entry it signed, so the rule only looks back and always ends.

So an excluded person gains nothing by coopting a friend or adding a phone in a colleague's name, root
or not, and an honest newcomer loses nothing when whoever coopted them graduates. Exclusion names the ACCOUNT and is for ever,
through departures, returns and successions. The account that is root at the quoted head may not be
excluded; somebody excluded BEFORE becoming root stays so. An `open` that no referent could read is void, so a report is
never filed for nobody. Excluding later may leave none: the app says that nobody reads the dossier.

**The devices the depositor keeps.** Every admission leads back to somebody, so excluding whoever founded
the scheme would block everybody they alone brought. `open` and `exclude` therefore carry a sorted list
`kept` of device ids that the depositor was SHOWN and trusts: each must be in post at the quoted head and
not belong to an excluded account, or the entry is void. A kept device is not blocked through its vouchers;
an excluded account always is. It launders nothing: a phone or a puppet the excluded person adds later is
not in the list, root or not. The app asks only when an exclusion would block others, and lists PHONES, so
one added in a colleague's name by others stands out. The list is also the remedy for such a phone,
which never counts as its owner's own.

**A current reader** is one named in the current generation's seals, by its rekey or a later `admit`.

| Entry | By | Effect |
| --- | --- | --- |
| `open` | depositor | exclusions, devices kept, generation 0 sealed to exactly the owed readers, the sealed answers |
| `message` | any current reader | chat |
| `admit` | any current reader | seals to ONE owed reader every generation the writer HOLDS, and lists the numbers it lacks; void only without the current one |
| `exclude` | depositor | names an account, the devices kept, and is itself a rekey, in one entry |
| `rekey` | any current reader | generation n+1 |
| `rotate-depositor` | depositor, old key AND new key | a new code's public keys, locator and token hash, a rekey without the old ones, and every earlier key sealed to the new code |
| `seal-fault` | a reader | says that the key sealed to it does not match its commitment |
| nine life cycle entries | referents, depositor | [the life cycle](vss-life-cycle.md) |

- A generation's seal list must equal the owed readers at the quoted head, sorted by reader key, or the
  entry is void: nobody can be left out or slipped in. An `open`, `rekey`, `exclude` or `rotate-depositor`
  carries the number of the generation it creates; any other entry, the current one.
- Only `open` and `message` carry a ciphertext; the others have an empty one and a zero nonce.
- **Before sealing**, a writer appends a `rekey` if the current generation has a reader no longer owed.
  This is read from state on every write. Any referent's app that meets such a dossier does it too, so
  a removal is followed up even in dossiers the remover cannot read. An owed reader not yet admitted
  blocks nothing.
- **`rotate-depositor` carries a signature by the NEW key** over
  `lp("canari-vss-rotate-v1") || dispositif || dossier || new sign key || new HPKE key`. The new key no longer hashes to the
  dossier's id, so this is what stops a server from presenting a dossier of its own making to whoever
  comes back with the new code. The server swaps the locator in the same transaction. If its answer is
  lost, the resend under the old code gets a 404: the app tries the NEW code before it believes that. Whoever rotates
  first locks the other out, which the screen says.
- Each seal is HPKE to one reader, its associated data being
  `lp("canari-vss-seal-v1") || log label || dossier || generation || reader key`; the key commitment carries the log label too. Seals are trusted because the signed entry contains them.
**Identified mode**: inside `open`'s ciphertext, the account's MLS device key signs
`lp("canari-vss-identity-v1") || dispositif || dossier || lp(account) || lp(device) || depositor's public key`. It holds against
every other user, not against a server that publishes a false device key, which is what BasicCredential
is worth everywhere in Canari. The device key may leave the server years before a
dispute, so every phone checks it against today's keys, and the first to see the dossier records ONE
verdict in the NOTES: `{ v, check: { account, device, key } }` (`key` null: none signed; `unlisted`:
none published), or `{ anonymous: true }`, so nothing tells the identified dossiers. It is never
believed over a phone's own check, and serves, named, once the device is gone (`identity_key`)
([vss-referents-space](../vss-referents-space.md#the-screens)).

**Referents' notes** (their private tags) are a SECOND log per dossier, same format under the label
`canari-vss-notes-v1`, opened by the first referent who writes one, with its own key sealed to the owed
referents and never the depositor, and never served on the depositor's routes. Exclusions live in the
main log, so every notes entry also quotes the MAIN log's head, never going backwards, and owed is
judged from it. A referent's app that meets an `exclude` rekeys the notes at once: the first thing an
excluded person must not read is a tag naming them. Built: [vss-notes](vss-notes.md).

**The acknowledgement** is no entry: the depositor's app shows it from the text the chain signed, next
to its own copy of the code. An entry repeating the code would hand the referents the depositor's keys.

Continues in [the anonymous path, costs and what the server learns](vss-dossiers-anonymous-path.md).
