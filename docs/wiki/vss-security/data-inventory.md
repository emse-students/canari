# VSS security model - what the server stores and can read

Part of [the VSS security model](../vss-security-model.md). Every table is in social-service
(`apps/social-service/src/migrations/`, migrations 222, 233, 234, 237 and 239). The rule behind all of them
(migration 222): **no time finer than a week and no GLOBAL serial id on a dossier or its entries** (per-dossier and per-chain `seq` ordinals exist, they are positions in a log and date nothing), since a timestamp
beside a report is what would pair it with a person's other traffic.

"Readable" means readable by the server in clear. Ciphertext is stored but not readable.

| Table | Holds | Readable by the server | Retention and deletion |
| --- | --- | --- | --- |
| `vss_dispositifs` | scheme id, name, root account id, creating administrator's id, demonstration flag, `createdAt` (a full timestamp: a scheme is public, it is not a report) | all of it | kept; the two account columns are anonymised at an account's deletion (`internal/account-erasure.ts`) |
| `vss_chain_entries` | the signed referent chain, one row per entry (opaque account ids, device keys, platforms) | all of it (it is signed, not secret); the server judges it | kept for ever: an entry cannot change without voiding every later one, so a deleted account keeps its opaque id there |
| `vss_documents` | the published form, emergency resources, acknowledgement text, keyed by the hash the chain signs | all of it (public by design, signed by the chain) | kept |
| `vss_dossiers` | dossier id (a hash of the depositor's public key), scheme, `locator`, `tokenHash`, week; since 237: `state`, `closedWeek`, `retentionYears`, `destroyWeek`, `eraseDueWeek`, `reminded`, `filedRetentionYears`, `filedEraseDelayDays`, `held` | all of it. It says how many dossiers exist, their week, their state, and when destruction falls due. It does NOT say who deposited, nor what | deleted by the daily sweep or an erase; the CHECK constraint of migration 239 allows only the four states |
| `vss_dossier_entries` | the dossier's signed encrypted log, one row per entry, with the entry's week | the plaintext header fields only (type, author device, generation, quoted chain head, sizes); content is ciphertext | `ON DELETE CASCADE` with the dossier |
| `vss_dossier_readers` | which referent device holds the current key of which dossier | all of it. This is the one metadata item that says WHO reads each dossier, so whom a depositor excluded | cascade; rewritten with each rekey |
| `vss_dossier_blobs` | encrypted 512 KiB chunks of attachments, a random file id, count, index, week | sizes and class only; no name, type or key | cascade; 5 files per dossier, 4 GiB per scheme |
| `vss_dossier_notes` | the referents' second log, signed and encrypted, no depositor reader | the same plaintext header fields; content is ciphertext | cascade; no time at all |
| `vss_dossier_tombstones`, `vss_dossier_tombstone_devices` | the opaque id of a destroyed dossier, the week, and one row per referent device that has not yet confirmed forgetting its copy | all of it; no content | deleted when the last device confirmed or left the chain |
| `vss_dossier_revocations` | the opaque dossier id and a device told to forget its copy (the depositor removed it from the readers) | all of it; no content | deleted when the device confirms, is re-added, or leaves the chain; deliberately no foreign key so it survives a destruction |
| sequence `vss_forget_generation` | a logical counter for the two tables above | n/a | never a clock |
| Redis hourly counter per scheme | how many reports were filed this hour (the proof-of-work price and the wall) | the count only | an hourly key; no row dates a report |

## What the server therefore learns

Stated exactly in [the anonymous path](../protocols/vss-dossiers-anonymous-path.md#what-the-server-still-learns):
how many dossiers a scheme has, the entries and size classes of each, each week of activity, which referent
devices read each (so who was excluded), and the lifecycle weeks above. It learns no testimony, no attachment name,
no follow-up code, no depositor account for an anonymous deposit, and no private note.

## What it does not store, by design

- An address, a cookie, a token or an account on the anonymous routes (nothing is forwarded by Canari's nginx).
- A push address beside an anonymous dossier: an anonymous dossier gets no push.
- The follow-up code, any dossier key, any referent device secret, the unlock biometric.
- A depositor's identity, even in identified mode: the signature is inside the seal.

## Other records touched by the scheme

- **Referent activity push**: a referent's device push registration and their notification settings are the
  ordinary push tables, not VSS tables; the push carries no content ([mechanisms](mechanisms.md#activity-push-content-free)).
  The category id `referent_activity` lives server side and in the store, in no payload.
- **PDF exports** exist only on the referent's phone; nothing of an export passes through the server.
- **Backups**: nightly backups hold the rows for their own rotation, which an erase cannot reach. "14 days" is the retention POLICY; a file is deleted at the next daily run after that, so up to about 16 days in practice ([backup](../infrastructure/backup.md))
  (declared in [register row C42](../compliance/register-of-processing.md)).
- **Account deletion**: `internal/account-erasure.ts` anonymises `vss_dispositifs.rootUserId` and `createdBy`
  and keeps `vss_chain_entries.entry` with a written reason. A deleted referent stays in post until removed.

## Retention summary

Closed or withdrawn dossier: 5 years by default (1 to 30 per scheme), extendable only upward, by an entry
recorded in the dossier. Pending erase: 14 days by default (1 to 365). A dossier left `received` is never
destroyed: one neutral reminder goes to the root. The register row for this processing is
[C42](../compliance/register-of-processing.md).
