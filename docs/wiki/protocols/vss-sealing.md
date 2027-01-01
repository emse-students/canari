# VSS sealing - X-Wing, the suite id, and what is refused

**Since 2027-01-01** (owner's decision; stage 6 of the post-quantum migration plan) every VSS seal is
made with a hybrid post-quantum KEM. This page is the only copy of the sealing suite; who a dossier is
sealed to and when is [vss-dossiers](vss-dossiers.md). Why now: reports are stored for years, and no real
one existed yet, so nothing had to be re-sealed. It serves principle 1, "your messages are yours"
([principes](../../principes.md)): a server that keeps the bytes today must not read them with a quantum
computer later.

## The suite, id 1

| Part | Choice |
| --- | --- |
| KEM | **X-Wing, `draft-connolly-cfrg-xwing-kem-11`** (ML-KEM-768 + X25519) |
| Key derivation | HKDF-SHA-256, salt `canari-vss-seal-v2` then the suite byte, `info` = the seal's associated data |
| AEAD | XChaCha20-Poly1305, zero nonce (the key is new with every encapsulation) |
| Seal | `0x01 || X-Wing ciphertext (1120) || encrypted dossier key (32) || tag (16)`: 1169 bytes |
| Sealing key, as carried | `0x01 || X-Wing public key (1216)`: 1217 bytes |
| Private key | the 32-byte X-Wing seed, derived where the X25519 secret was (`info` `xwing-seed`) |

The associated data of a seal is unchanged in shape:
`lp("canari-vss-seal-v2") || log label || dossier || generation || reader key (Ed25519 id)`.

It replaces HPKE (DHKEM X25519, AES-128-GCM). X-Wing's shared secret goes straight into HKDF: this is
not an RFC 9180 HPKE context, which the provider in the tree cannot build over X-Wing.

## Which library, and why not openmls

- ML-KEM-768 and SHA-3 are `libcrux-ml-kem` and `libcrux-sha3` (formally verified by Cryspen), X25519 is
  `x25519-dalek`. All were already in both Cargo lock files.
- The combiner and key expansion of the draft (sections 5.2 to 5.5) are `mls-core/src/vss/xwing.rs`,
  tested on the three vectors of the pinned revision (`tests/fixtures/xwing-draft-11.txt`).
- **Never the X-Wing of openmls 0.9.2**: its key derivation changed in 0.10. The RustCrypto `x-wing`
  crate it pulls in is not used either: unaudited, and reached only through that provider.
- The ML-KEM key pair expanded from the seed is generated into one heap slot (the unpacked API) and
  overwritten when the call ends, as the seed and this crate's own derivation buffers are. **`libcrux`'s
  internals are not**: `d || z` is passed to it by value and its key generation and decapsulation leave
  temporaries on the stack.

A later draft revision that changes a byte is a NEW suite id, never an edit.

## What is refused, each with its own code

| Bytes | Refusal |
| --- | --- |
| a seal or a carried key with another id | `unknown-suite`: the replay stops, it is not a void entry |
| a chain or log entry labelled `canari-vss-*-v1` | `retired-format`: classical, no referent has a post-quantum key, nothing is sealed to it |
| another unknown label | `update-required` |

**There is no fallback and no classical seal path**: the `-v1` chain, dossier, notes, device, seal and
rotate labels are gone, replaced by `-v2`. No real classical envelope can exist: no app release ever
pinned a real scheme (`frontend/src/lib/vss/pins.ts` is empty), and a scheme without a pin takes deposits
only if its genesis says demonstration. A **demonstration** scheme made before this change is dead: the
server does not list it and answers **410 `retired-scheme`** on every route that would replay it, its
dossiers are still erased on time, and an administrator creates a new scheme.

**A phone forgets a retired scheme on that 410 alone**, never on an absence: when a scheme or one of its
dossiers answers it, and, since retired schemes are not listed, when the referents' page asks about each
scheme the phone holds a chain of and the list lacks. The 410 only asks: the phone deletes the chain,
dossier and notes logs, expected head and forget ledger (`vss_referent_forget_scheme`) only if the chain it
holds is itself classical ([why](vss-referent-devices.md#a-wipe-is-gated-on-the-held-chain)); the device key
stays, other schemes use it.

## A key nothing may be sealed to

A device, an `open` or a `rotate-depositor` is void when its sealing key has an ML-KEM half that fails
the check of FIPS 203 section 7.2 (every encapsulation would refuse it and stop every report), or an
X25519 half that is one of the seven points of small order (the seal would rest on ML-KEM alone). The
server applies both (`isDeadKey`); `vss-dead-keys.txt` holds both copies to it.

## Sizes and ceilings

- A report sealed to 20 referent devices is about 25 KB (it was about 2 KB); the server takes an entry of
  512 KiB and nginx a public deposit of 1 MiB.
- A new follow-up code hands over every key generation (1173 bytes each) and seals to every reader (1201
  bytes each) in ONE entry: 300 generations and 40 devices are about 400 KB, under the 512 KiB ceiling.
  A generation is made when somebody is removed or excluded.
- A dossier and its notes take 48 MiB ([anonymous path](vss-dossiers-anonymous-path.md#how-much-a-log-takes)),
  sized for 300 generations, 40 newcomers each handed the whole past and 20 new codes (about 30 MiB). No
  wall applies to the ENTRY that is a new key over a reader who left, so a stolen phone is always shut out.
  Each departure therefore adds about readers x 1201 bytes to every dossier, bounded by the room the chain
  has for removals and re-adds.
- A device card is 1314 bytes, about 1850 characters in a QR text: it is shown
  [in parts](vss-referent-devices.md#a-card-is-shown-in-parts).
- The server stores the same columns as before; only the bytes of its entries grew. No migration.
