import { readLeafNodeHead } from './key-package-leaf';
import { readMlsOpaque } from './mls-tls';

/**
 * The epoch an MLS frame was sealed at, read from its CLEAR header - the one fact about a
 * ciphertext this server can know without a key.
 *
 * RFC 9420 section 6: an `MLSMessage` is `version (u16) || wire_format (u16) || body`, and both
 * framed bodies this server relays - `PublicMessage` (commits) and `PrivateMessage` (application
 * frames) - begin with `group_id<V> || epoch (u64)`, unencrypted, so a delivery service can route
 * them. `<V>` is the RFC's variable-length prefix (section 2.1.2): the top two bits of the first
 * byte give the prefix length (1, 2 or 4 bytes).
 *
 * WHY THE SERVER NEEDS IT (user, 2026-09-28). A device added while its phone was dead is `pending`
 * until its own join reports it, and it is queued every frame sealed at or after the epoch its
 * Welcome admits it at (`DeviceGroupMembership.admittedAtEpoch`). A member lagging one commit
 * behind can still seal at the older epoch, which the newcomer can never open - and the frame's own
 * header is what separates the two, so it is read rather than assumed.
 *
 * Checked against production-shaped rows on the local estate on 2026-09-27: every application
 * frame read the group's `activeEpoch`, every commit its base epoch (one below).
 *
 * @returns the epoch, or null for anything that is not a framed MLS 1.0 message (a Welcome, a
 *   GroupInfo, a KeyPackage, or bytes that do not parse). Null is an answer - "not a frame this
 *   rule speaks about" - and the caller routes on it rather than guessing.
 */
export function mlsFrameEpoch(protoBase64: string): number | null {
  const bytes = Buffer.from(protoBase64, 'base64');
  return framedWireFormat(bytes) === null ? null : (readFramedHeader(bytes)?.epoch ?? null);
}

/**
 * What a submitted commit's CLEAR header says it is: the group and epoch it was built on, and
 * whether it is an EXTERNAL commit - the one way a device outside the tree commits. Null when it is
 * not the shape of either kind of commit Canari sends.
 *
 * RFC 9420 section 6. A member commit is a `PrivateMessage` (wire format 2): its sender and content
 * type are encrypted. An external commit is always a `PublicMessage` (section 12.4.3.2) whose
 * `FramedContent` continues `group_id<V> || epoch` with `sender_type` = `new_member_commit` (4),
 * `authenticated_data<V>` and `content_type` = commit (3), all in the clear. A `PublicMessage` that
 * is anything else is refused: Canari sends none. Measured on 5 000 production commits, 2026-10-22:
 * every member commit was a `PrivateMessage`, every `PublicMessage` a well-formed external commit,
 * and every header named its own group and the request's base epoch.
 *
 * AN EXTERNAL COMMIT ALSO NAMES ITS NEW LEAF, IN THE CLEAR. Its `Commit` follows the content type -
 * `proposals<V> || optional<UpdatePath>` - and RFC 9420 section 12.4.3.2 makes the path mandatory
 * there, so the joiner's `LeafNode`, and the BasicCredential identity in it, is readable without a
 * key (`leafIdentity`). An external commit with no path, or a non-basic credential, is refused:
 * no conforming client sends one. Its proposals are in the clear too, and the index of every
 * Remove among them is read (`removedLeaves`), because RFC 9420 lets an external commit remove only
 * the joiner's own prior leaf; anything but an inline ExternalInit or Remove is refused.
 *
 * WHAT IT PROVES AND WHAT IT DOES NOT: the bytes CLAIM a shape; this server holds no key to check
 * the signature. The commit gate pairs the claim with who may commit, the leaf identity with the
 * authenticated caller, and the group and epoch with the request's own.
 */
export function readCommitFrame(protoBase64: string): CommitFrame | null {
  const bytes = Buffer.from(protoBase64, 'base64');
  const wireFormat = framedWireFormat(bytes);
  if (wireFormat === null) return null;
  const header = readFramedHeader(bytes);
  if (!header) return null;
  if (wireFormat === 2) return { groupId: header.groupId, epoch: header.epoch, external: false };

  let offset = header.next;
  if (bytes.length < offset + 1 || bytes.readUInt8(offset) !== 4) return null;
  const authenticatedData = readMlsOpaque(bytes, offset + 1);
  if (!authenticatedData) return null;
  offset = authenticatedData.next;
  if (bytes.length < offset + 1 || bytes.readUInt8(offset) !== 3) return null;
  // Commit: proposals<V>, then optional<UpdatePath> (presence byte 1), whose first field is the
  // committer's new LeafNode.
  const proposals = readMlsOpaque(bytes, offset + 1);
  if (!proposals) return null;
  const removedLeaves = readExternalCommitRemovals(proposals.bytes);
  if (!removedLeaves) return null;
  if (bytes.length < proposals.next + 1 || bytes.readUInt8(proposals.next) !== 1) return null;
  const leaf = readLeafNodeHead(bytes, proposals.next + 1);
  if (!leaf) return null;
  return {
    groupId: header.groupId,
    epoch: header.epoch,
    external: true,
    leafIdentity: leaf.identity,
    removedLeaves,
  };
}

/** RFC 9420 `ProposalOrRefType.proposal` - an inline proposal. */
const PROPOSAL_INLINE = 1;
/** RFC 9420 `ProposalType.remove`. */
const PROPOSAL_REMOVE = 3;
/** RFC 9420 `ProposalType.external_init`. */
const PROPOSAL_EXTERNAL_INIT = 6;

/**
 * The leaf indices an external commit's Remove proposals name, read from its `proposals<V>`
 * contents - or null for any proposal a Canari external commit never carries.
 *
 * A Canari external commit holds one inline ExternalInit (`kem_output<V>`) and, when the joiner is
 * replacing its own prior leaf, one inline Remove (`removed`, a u32) - OpenMLS's external-commit
 * builder adds nothing else. A pre-shared key, a proposal by reference or any other type is
 * therefore not the shape this estate sends, and it is refused like every other malformed commit.
 */
function readExternalCommitRemovals(proposals: Buffer): number[] | null {
  const removed: number[] = [];
  let offset = 0;
  while (offset < proposals.length) {
    if (proposals.length < offset + 3 || proposals.readUInt8(offset) !== PROPOSAL_INLINE) {
      return null;
    }
    const type = proposals.readUInt16BE(offset + 1);
    offset += 3;
    if (type === PROPOSAL_EXTERNAL_INIT) {
      const kemOutput = readMlsOpaque(proposals, offset);
      if (!kemOutput) return null;
      offset = kemOutput.next;
    } else if (type === PROPOSAL_REMOVE) {
      if (proposals.length < offset + 4) return null;
      removed.push(proposals.readUInt32BE(offset));
      offset += 4;
    } else {
      return null;
    }
  }
  return removed;
}

/**
 * A commit's clear header, as `readCommitFrame` reads it. Only an external commit carries
 * `leafIdentity` and `removedLeaves`: a member commit is a `PrivateMessage`, whose content this
 * server cannot read. `removedLeaves` is the leaf index of every Remove the commit carries - empty
 * for a first join, one index for a joiner replacing its own prior leaf.
 */
export type CommitFrame =
  | { groupId: string; epoch: number; external: false }
  | {
      groupId: string;
      epoch: number;
      external: true;
      leafIdentity: string;
      removedLeaves: number[];
    };

/**
 * Whether `protoBase64` is an MLS 1.0 `PublicMessage` (wire format 1) - a handshake frame in the
 * clear, which in this estate is only ever an external commit.
 *
 * THE SEND ROUTES RELAY ONLY PRIVATE (APPLICATION) FRAMES; A PUBLIC HANDSHAKE FRAME GOES THROUGH THE
 * COMMIT ROUTE. Every client sender seals through `create_message` in `mls-core`, and no group here
 * sets a wire-format policy, so openmls's default `PURE_CIPHERTEXT` makes every application frame
 * and proposal a `PrivateMessage`; external commits go to `POST /mls/commit`, where
 * {@link readCommitFrame} and the gate read them. A public frame on a send route would reach
 * members without that gate, so `clientSendRefusal` and the background send refuse it.
 */
export function isPublicMlsFrame(protoBase64: string): boolean {
  return framedWireFormat(Buffer.from(protoBase64, 'base64')) === 1;
}

/** The wire format of a framed MLS 1.0 message - `PublicMessage` (1) or `PrivateMessage` (2) - or null. */
function framedWireFormat(bytes: Buffer): 1 | 2 | null {
  // version mls10 = 1; wire_format public_message = 1, private_message = 2.
  if (bytes.length < 5 || bytes.readUInt16BE(0) !== 1) return null;
  const wireFormat = bytes.readUInt16BE(2);
  return wireFormat === 1 || wireFormat === 2 ? wireFormat : null;
}

/**
 * `group_id<V> || epoch` of a framed message (both wire formats begin with them), as the group id's
 * text - the server's group id IS the MLS group id - and the offset after the epoch.
 */
function readFramedHeader(bytes: Buffer): { groupId: string; epoch: number; next: number } | null {
  const groupId = readMlsOpaque(bytes, 4);
  if (!groupId) return null;
  const offset = groupId.next;
  if (bytes.length < offset + 8) return null;
  const epoch = bytes.readBigUInt64BE(offset);
  if (epoch > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { groupId: groupId.bytes.toString('utf8'), epoch: Number(epoch), next: offset + 8 };
}

/**
 * How many PAST epochs of message secrets every Canari client keeps: `max_past_epochs(2)` in
 * `frontend/mls-core` (`group.rs`, `welcome.rs`). OpenMLS stores the current epoch plus this many
 * before it, so a member at epoch E opens frames sealed at E, E-1 and E-2, and nothing older.
 */
export const MLS_MAX_PAST_EPOCHS = 2;

/**
 * Whether a frame sealed at `frameEpoch` is already outside the past-epoch window of a member at
 * the group's `activeEpoch` - unreadable to every member that is up to date, the moment it is sent.
 *
 * WHY THE SERVER ASKS (backlog, 2026-10-12 console export): seed requests sealed at epochs 135-138
 * reached a key group at 141, no current member could open them, and each loss drove a re-ask. The
 * sender cannot know it is behind while the commits are still in flight to it; the server holds
 * both numbers at send time, so it is where the lagging sender is named.
 */
export function isBeyondPastEpochWindow(frameEpoch: number, activeEpoch: number): boolean {
  return frameEpoch < activeEpoch - MLS_MAX_PAST_EPOCHS;
}

/**
 * Whether an application frame sealed at `frameEpoch` was sealed BEFORE the commit that admitted
 * `seat`, so the seat's device can never open it.
 *
 * A device admitted by a commit built on base epoch B holds the group from B + 1: a Welcome and an
 * external join both start with no secrets of an earlier epoch, so a frame sealed at B or below is
 * unreadable to it however it is delivered. A member that has not applied the join yet still seals
 * at B after the join is accepted - the ordinary race of a send crossing a join - and that frame
 * used to be queued and pushed to the newcomer anyway, which acknowledged it as
 * `past-epoch-application`, counted it a loss and asked its peers for a seed it was never owed
 * (rig log 2026-10-25: `msg_epoch=5 group_epoch=6` right after `externalJoin ... base epoch 5`).
 *
 * A key group's PUBLISHER is recorded by {@link publisherAdmissionBase} - the base that leads to
 * the epoch it holds - so a frame a peer seals at that epoch reaches it. The publish records an
 * admission on ANY active seat that has none, not only the creator's, so recording the held epoch
 * itself would withhold frames a member can read; and past the creation's publish (epoch 0) the
 * value is written INFERRED, so it never withholds at all - such a member may have been in the tree
 * long before it published. A conversation's CREATOR is recorded at 0, the
 * epoch it holds: one epoch too strict, which drops nothing, because no other device ever holds
 * the epoch a group was created at, so nothing is sealed there for it.
 *
 * An INFERRED floor (`admissionInferred`) is no admission - it may be later than the real one - so
 * it never withholds a frame, and no recorded admission (null) never does either.
 */
export function sealedBeforeAdmission(
  frameEpoch: number,
  seat: { admittedByBaseEpoch: number | null; admissionInferred: boolean }
): boolean {
  if (seat.admittedByBaseEpoch === null || seat.admittedByBaseEpoch === undefined) return false;
  if (seat.admissionInferred) return false;
  return frameEpoch <= seat.admittedByBaseEpoch;
}

/** What a seat records of its admission - the part {@link sealedBeforeAdmission} reads. */
export type DeviceAdmissionFloor = {
  admittedByBaseEpoch: number | null;
  admissionInferred: boolean;
};

/**
 * The history-stream rows a reader's DEVICE can ever open: a row sealed BEFORE its seat's admission
 * is dropped, the page's other rows pass untouched.
 *
 * **THE FLOOR OF A DEVICE IS NOT THE FLOOR OF ITS PERSON.** The windows the stream is filtered on
 * (`withheldWindows`) are per PERSON: a member's new device, a device revoked and wiped, or any
 * 1:1 or key group (which withhold no arrival span) reads the whole stream since the person's
 * arrival. Every frame of it sealed before THIS device was admitted is unreadable by construction
 * (a Welcome and an external join both start with no secret of an earlier epoch), so the device
 * acknowledged each as `past-epoch-application`, called it a loss, and escalated a reconciliation
 * for ciphertext nobody can ever give it (HEAL-REVOKE-5, dev 2026-12-23: 238 elections over 28
 * groups, never settled). The server records the admission ({@link sealedBeforeAdmission}) and the
 * frame's epoch is in its clear header, so the decision is made here, where both are known, and the
 * device is never handed the frame. The CONTENT of those messages still reaches it, from a member's
 * store, by the ordinary state comparison.
 *
 * DROPPED, NEVER MARKED, for the reason `withholdExcludedHistoryRows` states. A row whose epoch
 * cannot be read, or that names another group than the stream's, is KEPT: a drop is only ever for a
 * frame proven unreadable by THIS seat.
 *
 * @returns the rows kept, and how many were dropped (for the caller's log line).
 */
export function withholdSealedBeforeAdmissionRows(
  rows: Record<string, unknown>[],
  seat: DeviceAdmissionFloor | undefined,
  groupId: string
): { rows: Record<string, unknown>[]; withheld: number } {
  if (!seat || seat.admittedByBaseEpoch === null || seat.admissionInferred) {
    return { rows, withheld: 0 };
  }
  const kept = rows.filter((row) => {
    const content = row['content'];
    if (typeof content !== 'string') return true;
    const bytes = Buffer.from(content, 'base64');
    const header = framedWireFormat(bytes) === null ? null : readFramedHeader(bytes);
    // A frame whose header names ANOTHER group is no proof about this stream's seat: kept.
    return (
      header === null || header.groupId !== groupId || !sealedBeforeAdmission(header.epoch, seat)
    );
  });
  return { rows: kept, withheld: rows.length - kept.length };
}

/**
 * The admission recorded for a key group's PUBLISHER, which holds `heldEpoch` and was admitted by
 * no commit this server saw (the creator, or a member whose seat carries no admission yet).
 *
 * An admission is a commit's BASE - the device holds the group from base + 1 - so a device that
 * holds `heldEpoch` is recorded at `heldEpoch - 1`: it is then neither withheld a frame sealed at
 * the epoch it holds ({@link sealedBeforeAdmission}) nor refused the time of the commit that led
 * there, the same floor an external join at that base would have set. Never below 0, the base of
 * the first commit.
 */
export function publisherAdmissionBase(heldEpoch: number): number {
  return Math.max(0, heldEpoch - 1);
}

/**
 * What a device's undelivered application frames of ONE group say about the epochs they were sealed
 * at, read from their clear headers (`mlsFrameEpoch`).
 *
 * WHY A PHONE ASKS (2026-12-24): a background Add that catches a phone up and then merges moves its
 * state `k + 1` epochs on, and the state keeps only the last {@link MLS_MAX_PAST_EPOCHS} epochs' secrets,
 * so a frame still queued for the app, sealed at an epoch older than that, would become unreadable
 * for good. Only the SERVER knows what is still queued for the device, so it names the distinct
 * epochs and the phone derives its bound from them - never from a constant.
 *
 * `epochs` is ascending and distinct. `unreadable` counts frames whose header did not parse: the
 * bound is then UNKNOWN, and the caller must not proceed on it.
 */
export interface QueuedFrameEpochs {
  count: number;
  epochs: number[];
  unreadable: number;
}

/** Reads {@link QueuedFrameEpochs} from the leading base64 of each queued frame (a header is enough). */
export function queuedFrameEpochs(heads: Array<string | null | undefined>): QueuedFrameEpochs {
  const seen = new Set<number>();
  let unreadable = 0;
  for (const head of heads) {
    const epoch = head ? mlsFrameEpoch(head) : null;
    if (epoch === null) unreadable++;
    else seen.add(epoch);
  }
  return { count: heads.length, epochs: [...seen].sort((a, b) => a - b), unreadable };
}

/** The most queued frames one read of a device's queue inspects: past it the bound is unknown. */
export const QUEUED_FRAME_EPOCHS_ROW_CAP = 128;

/**
 * What a member commit at `baseEpoch` would do to the committing device's own queued frames, read
 * from {@link QueuedFrameEpochs}.
 *
 * WHY THE GATE ASKS (2026-12-24, review of #5254): a device that commits at `G` moves its own state
 * to `G + 1`, which opens frames sealed at `G + 1`, `G` and `G - 1` and nothing older
 * ({@link MLS_MAX_PAST_EPOCHS}). A frame still queued for it, sealed older than that, becomes
 * unreadable for good the moment the commit merges - lost by the committer's OWN gesture, which no
 * peer can repair (principle 2: the essential is never lost). The window is the same one
 * {@link isBeyondPastEpochWindow} applies to a send, evaluated at the epoch the commit creates.
 *
 * `stranded` is ascending; `unknown` is true when the queue could not be read in full (an
 * unreadable header, a queue over {@link QUEUED_FRAME_EPOCHS_ROW_CAP}): the bound is then NOT known,
 * and the caller treats it as the refusal it is - a drain of the queue lifts both.
 */
export function framesStrandedByCommit(
  queued: QueuedFrameEpochs,
  baseEpoch: number
): { stranded: number[]; unknown: boolean } {
  return {
    stranded: queued.epochs.filter((e) => isBeyondPastEpochWindow(e, baseEpoch + 1)),
    unknown: queued.unreadable > 0,
  };
}

/**
 * The reason the commit gate answers (`{accepted: false, reason, currentEpoch}`, nothing advanced)
 * when a member commit would strand the committing device's own queued frames
 * ({@link framesStrandedByCommit}). The epoch did not move: the committer drains its queue and
 * submits again, and a background Add leaves the group to the app's open.
 */
export const QUEUED_FRAME_WOULD_STRAND_REASON = 'queued_frame_would_strand';
