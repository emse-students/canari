import { GraineSealUnavailableError } from './sealUnavailable';
import { openWithGraine } from '$lib/crypto/graine';
import {
  finishGraineV2Open,
  GraineSignatureError,
  prepareGraineV2Open,
  requireGraineVerdicts,
  sealWithGraineV2,
  type GraineSignatureCheck,
  type GraineSignatureEngine,
  type GraineSignatureVerdict,
  type PreparedGraineV2Open,
} from '$lib/crypto/graineV2';
import {
  StoreWriteRefusedError,
  type StoredGraineSession,
  type StoredGraineV2,
} from '$lib/db/types';
import {
  cacheGraineSession,
  cachedGraineSession,
  claimOpenedKey,
  rawChannelId,
  requireGraineRuntime,
  scopeForChannel,
} from './runtime';
import {
  distributeGraineSeed,
  GraineDistributionUnavailableError,
  readDistributionEpoch,
  readKeyGroupRun,
} from './seedDistribution';
import { reserveOutboundSlot } from './sessionManager';
import { endorseNewSession } from './endorseSession';
import { mirrorGraineSeed } from './graineMirror';
import { fromBase64 } from '$lib/utils/hex';
import { FollowerTabSendError } from '$lib/mls-client/commitSubmission';
import {
  openHandedOver,
  promotionReloadOwed,
  sealForHandover,
} from '$lib/mls-client/frameFromAnyTab';
import { SalonNotLoadableError, whenSalonSendable } from './salonSendGate';
import {
  type DelegatedCommitExecutors,
  type DelegationRefusal,
} from '$lib/utils/chat/tabCommitDelegation';
import { postSealedChannelMessage, type SalonPost } from '$lib/utils/chat/channelPost';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';
import { padToBucket } from '$lib/utils/graine/payloadPadding';

/**
 * Sealing and opening ONE channel message under a Graine session.
 *
 * The seam that replaces the server-derived epoch key. Everything above it (`channelCrypto`) still
 * deals in a ciphertext, a nonce and a row; what changed underneath is that the server holds no key
 * to any of it.
 *
 * Protocol: `docs/wiki/protocols/channel-encryption.md`.
 */

/** What a sealed channel message puts on the wire. */
export interface SealedChannelMessage {
  ciphertext: string;
  nonce: string;
  senderSessionId: string;
  messageIndex: number;
  /** The session key's signature over the header, nonce and ciphertext (Graine v2, section 21). */
  signature: string;
  /**
   * The frame that distributed this session's seed, and the key group it was sealed on - on EVERY
   * message, not the first: a push can be withheld (a salon set to mentions), so the first message a
   * phone RECEIVES under a session is not always the first one sent (channel-encryption section 19).
   */
  seedFrame: string;
  seedGroupId: string;
}

/** What opening a message needs, exactly as the server hands it back. */
export interface OpenableChannelMessage {
  /** The server row id - what a replay is told apart by. */
  id: string;
  /** The author the SERVER names. Under a v2 session it must be the session's minter. */
  senderId: string;
  ciphertext: string;
  nonce: string | null;
  senderSessionId: string | null;
  messageIndex: number | null;
  /** Graine v2's session signature; absent from a v1 row, and REQUIRED under a v2 session. */
  signature?: string | null;
}

/**
 * Thrown when a v2 row reaches its final step with no signature verdict: the engine answered fewer
 * verdicts than it was asked, a defect upstream and never a row to skip.
 */
export class GraineVerdictMissingError extends Error {
  constructor(readonly sessionId: string) {
    super(`[GRAINE] v2 row of session ${sessionId} finished without a signature verdict`);
    this.name = 'GraineVerdictMissingError';
  }
}

/**
 * Thrown when this device does not hold the seed a message names.
 *
 * A TYPE, because it is the one unreadability a repair can fix (WP-33), and the caller decides
 * that from the class - never from the sentence. It carries the session id so the request can be
 * addressed without re-parsing anything.
 */
export class GraineSessionUnavailableError extends Error {
  constructor(
    readonly sessionId: string,
    readonly channelId: string
  ) {
    super(`[GRAINE] no seed for session ${sessionId} in channel ${channelId.slice(0, 8)}`);
    this.name = 'GraineSessionUnavailableError';
  }
}

/**
 * Thrown when an UNSIGNED row names a session this device does not hold.
 *
 * An unsigned row can only open under a v1 seed (a v2 session refuses a row with no signature), and
 * a v1 seed that ARRIVES is refused since `minClientVersion` reached the v2 writer (channel-encryption
 * section 21.7). So no peer can make this row readable here, and asking one would be learning by
 * failing what the missing signature already says. Deliberately NOT a
 * {@link GraineSessionUnavailableError}: that class is the one that asks.
 *
 * A server that strips the signature of a v2 row this device lacks the seed for lands here too. It
 * can only make that row unreadable, which withholding the row would do as well.
 */
export class GraineV1SessionNotHeldError extends Error {
  constructor(
    readonly sessionId: string,
    readonly channelId: string
  ) {
    super(
      `[GRAINE] unsigned row under session ${sessionId} in channel ${channelId.slice(0, 8)}: a v1 session this device does not hold, and a v1 seed is no longer accepted`
    );
    this.name = 'GraineV1SessionNotHeldError';
  }
}

/**
 * Thrown when a message sits below the first index this device may derive.
 *
 * Deliberately NOT the same failure as a missing seed, though both render the same way. This one
 * is the protocol working: the seed was handed over mid-session, and the messages before it are
 * ones this member was not yet entitled to. A repair would return the identical seed, so asking
 * for one would loop for ever.
 */
export class GraineBelowFirstIndexError extends Error {
  constructor(
    readonly sessionId: string,
    readonly index: number,
    readonly firstIndex: number
  ) {
    super(
      `[GRAINE] message ${index} of session ${sessionId} is below the handover floor ${firstIndex}`
    );
    this.name = 'GraineBelowFirstIndexError';
  }
}

/**
 * Thrown when a row under a v2 session names an author who is not the session's minter.
 *
 * The server relabelled it, or a member tried to post under a session that is not theirs. A FAULT,
 * never a missing seed: a repair would hand back the same seed, whose minter is still somebody else.
 */
export class GraineAuthorMismatchError extends Error {
  constructor(
    readonly sessionId: string,
    readonly claimed: string,
    readonly minter: string
  ) {
    super(
      `[GRAINE] AUTHOR MISMATCH session ${sessionId}: the row names ${claimed}, the session was minted by ${minter}`
    );
    this.name = 'GraineAuthorMismatchError';
  }
}

/** Thrown when a row under a v2 session is served in another salon than the session's. A FAULT. */
export class GraineChannelMismatchError extends Error {
  constructor(
    readonly sessionId: string,
    readonly servedIn: string,
    readonly sessionChannel: string
  ) {
    super(
      `[GRAINE] CHANNEL MISMATCH session ${sessionId}: served in ${servedIn.slice(0, 8)}, belongs to ${sessionChannel.slice(0, 8)}`
    );
    this.name = 'GraineChannelMismatchError';
  }
}

/**
 * Thrown for a second row naming a message key another row already opened - a replayed ciphertext.
 * Shown once: the first row stays, this one is not rendered.
 */
export class GraineReplayError extends Error {
  constructor(
    readonly sessionId: string,
    readonly index: number,
    readonly firstRowId: string
  ) {
    super(
      `[GRAINE] REPLAY of message ${index} of session ${sessionId}, first seen as ${firstRowId}`
    );
    this.name = 'GraineReplayError';
  }
}

/** Thrown when a channel's community is unknown to this session, so nothing can be sealed for it. */
export class GraineUnknownChannelError extends GraineSealUnavailableError {
  constructor(readonly channelId: string) {
    super(
      `[GRAINE] channel ${channelId.slice(0, 8)} belongs to no community this session has loaded`,
      'unknown-channel'
    );
    this.name = 'GraineUnknownChannelError';
  }
}

/**
 * Seals `payload` for `channelId` under this device's current outbound session.
 *
 * Everything hard is one layer down: {@link reserveOutboundSlot} decides whether the session in
 * hand may still be used, mints and distributes one when it may not, and hands back an index that
 * is reserved exactly once.
 */
export async function sealChannelMessage(
  channelId: string,
  payload: Uint8Array,
  options: {
    asExecutor?: boolean;
    /** What to post with it, carried only when no durable queue of the caller re-sends it. */
    postIfAdopted?: SalonPost;
  } = {}
): Promise<SealedChannelMessage> {
  const channel = rawChannelId(channelId);
  // ROUNDED TO A SIZE BUCKET BEFORE ANYTHING ELSE (owner, 2026-12-30), so a follower's hand-over to the
  // leader carries the padded bytes too; padding an already padded payload adds nothing.
  const padded = padToBucket(payload);
  // A LEADER EXECUTOR NEVER DELEGATES: it runs a follower's request, and handing that request on to
  // whoever leads now would make one gesture two requests. Where a follower hands over, the executor
  // is told the lead left - by type - and answers its follower (`salonSealExecutors`).
  if (options.asExecutor && !mlsGestureHost().runsHere()) throw new SealRunLeadLostError(channel);
  // A FOLLOWER TAB SEALS NOTHING ITSELF (2026-11-11): reserving an index writes the shared Graine
  // store, a rotation mints and DISTRIBUTES a seed with an MLS frame from its forked copy, and the
  // frame bumps the shared send ledger. The leader seals on its own session and hands the sealed
  // message back; this tab posts it as it would its own.
  if (!mlsGestureHost().runsHere()) {
    // Promoted in place, its reload owed: this tab may not seal and nobody else would - refused, typed.
    if (promotionReloadOwed(`the seal of a message for channel ${channel.slice(0, 8)}`)) {
      throw new GraineSealUnavailableError(
        `[GRAINE] cannot seal for channel ${channel.slice(0, 8)}: this tab reloads as the leader`,
        'tab-reloading'
      );
    }
    return sealOnLeaderTab(channel, padded, options.postIfAdopted);
  }
  const { storage, deviceKey, userId, mlsService } = requireGraineRuntime(
    `cannot seal a message for channel ${channel.slice(0, 8)}`
  );

  // THE SCOPE, not the community: a private salon's seed travels on the salon's own group, whose
  // roster is the people who may open it. Reading the community here is what used to seal every
  // private salon's seed to every member of the community.
  const scope = scopeForChannel(channel);
  if (!scope) throw new GraineUnknownChannelError(channel);
  const workspaceId = scope.workspaceId;

  // Null, not zero: a scope whose distribution group is not in hand cannot receive a seed, so
  // sealing under a session nobody will ever be able to read is refused here rather than
  // discovered by every reader separately.
  const reading = readDistributionEpoch(mlsService, scope);
  if ('unavailable' in reading) {
    const refusal = new GraineDistributionUnavailableError(scope, reading.unavailable);
    // AT A LEVEL THAT ACCUSES: nothing left the device, and the member sees a refusal. Which of the
    // four facts was missing is what tells a join not landed from a catch-up that never closed.
    console.error(`[SEND] seal refused for channel ${channel.slice(0, 8)}: ${refusal.message}`);
    throw refusal;
  }
  const distributionEpoch = reading.epoch;

  let slot;
  try {
    slot = await reserveOutboundSlot(
      {
        storage,
        deviceKeyB64: deviceKey(),
        distributionEpoch,
        readRun: () => readKeyGroupRun(mlsService, scope),
        distribute: (session) => distributeGraineSeed(mlsService, scope, session),
        endorse: (session) => endorseNewSession(mlsService, session),
        // ONLY THE LEADER WRITES THE SHARED SESSION STORE, and that is read at the write itself: a
        // reservation begun while leading and resumed after the lead left must not roll back a count
        // the new leader has advanced since (two messages at one index).
        mayWrite: () => mlsGestureHost().runsHere(),
      },
      { workspaceId, channelId: channel, senderId: userId }
    );
  } catch (e) {
    // THIS TAB'S OWN SEAL, ITS LEAD LOST DURING THE RESERVATION: the write refused at the put, or
    // the seed's distribution refused by `sendMessage` - nothing was sealed and the message never
    // leaves. Classified HERE, as the seal's typed "nothing sent", so the send path answers it as
    // one (`messaging.ts`: `error`, its Retry safe) instead of an outcome unknown. An executor's run
    // keeps the raw types: `salonSealExecutors` answers its follower `unsent` from them.
    if (!options.asExecutor && isLeadLostDuringReservation(e)) {
      console.warn(
        `[GRAINE] seal for channel ${channel.slice(0, 8)} not made: the lead left this tab during the reservation - nothing sealed`
      );
      throw new GraineSealUnavailableError(
        `[GRAINE] cannot seal for channel ${channel.slice(0, 8)}: the lead left this tab during the reservation`,
        'main-tab-lead-lost'
      );
    }
    throw e;
  }
  // A re-distributed session carries a new frame; the cache must not hand the old one back.
  if (slot.redistributed) cacheGraineSession(slot.session);
  if (slot.minted) {
    cacheGraineSession(slot.session);
    // This device's own sessions are mirrored too: a push echoing our own salon message to our
    // OTHER devices carries the same session, and those devices mirror it on receipt - but the
    // sending device is also a receiving one for everything that follows in the salon.
    await mirrorGraineSeed(slot.session, userId);
  }

  // GUARANTEED BY THE ROTATION, NOT HOPED FOR: `graineOutboundVerdict` mints a new session for
  // any that lacks a frame, so reaching here without one is a broken invariant and says so.
  const frame = slot.session.distributionFrame;
  if (!frame) {
    throw new Error(
      `[GRAINE] session ${slot.session.sessionId} reached the seal with no distribution frame`
    );
  }

  // V2 BY THE SAME ROTATION: `graineOutboundVerdict` mints anew any session this device cannot
  // sign under, so a missing secret here is a broken invariant too.
  const secret = slot.session.v2?.signingSecretKeyB64;
  if (!secret) {
    throw new Error(
      `[GRAINE] session ${slot.session.sessionId} reached the seal with no signing secret`
    );
  }
  const sealed = await sealWithGraineV2(
    fromBase64(slot.session.seedB64),
    {
      channelId: channel,
      sessionId: slot.session.sessionId,
      minterUserId: slot.session.senderId,
      index: slot.index,
    },
    padded,
    fromBase64(secret),
    mlsService.graineSignatureEngine()
  );
  return {
    ciphertext: sealed.ciphertext,
    nonce: sealed.nonce,
    signature: sealed.signature,
    senderSessionId: slot.session.sessionId,
    messageIndex: slot.index,
    seedFrame: frame.protoB64,
    seedGroupId: frame.groupId,
  };
}

/**
 * Opens a channel message row, or throws the reason it cannot be opened.
 *
 * **Every failure is a throw with a type, never a null.** An unreadable message and an empty one
 * are different facts, and the whole point of this rework is that the second one stops being how
 * the first one looks.
 */
export async function openChannelMessage(
  channelId: string,
  row: OpenableChannelMessage
): Promise<Uint8Array> {
  return (await openChannelMessageProving(channelId, row)).bytes;
}

/** A live row's plaintext, and whether the open PROVED who wrote it. */
export interface ProvenChannelOpening {
  bytes: Uint8Array;
  /**
   * True only under a Graine v2 session, whose open checked the minter the server named and the
   * session's signature (channel-encryption section 21). A v1 row opens for whoever the server
   * names, so its `senderId` is only the server's word. The SAME fact the native push reader hands
   * its banner as `authorProven` (`background.rs` `open_graine_push`): the WebSocket trigger of a
   * salon banner carries it to the native builder, so both triggers name one speaker.
   */
  authorProven: boolean;
}

/**
 * {@link openChannelMessage}, keeping the one fact the open learns about the AUTHOR: whether it was
 * proven. Same checks, same typed throws.
 */
export async function openChannelMessageProving(
  channelId: string,
  row: OpenableChannelMessage
): Promise<ProvenChannelOpening> {
  const prepared = await prepareChannelMessage(channelId, row);
  const verdict =
    prepared.kind === 'v2'
      ? await prepared.engine.verifySignature(
          prepared.open.check.publicKey,
          prepared.open.check.message,
          prepared.open.check.signature
        )
      : undefined;
  return {
    bytes: await finishChannelMessage(prepared, verdict),
    authorProven: prepared.kind === 'v2',
  };
}

/** What one row of a page came to: its plaintext, or the typed reason it cannot be shown. */
export type ChannelPageOpening = { ok: true; bytes: Uint8Array } | { ok: false; error: unknown };

/**
 * The most checks one engine call carries. A salon page is 200 rows; a whole-history search pages
 * up to 2000, and splitting it keeps each crossing of the bridge, and each blocking task in the
 * engine, the size of one page.
 */
export const GRAINE_SIGNATURE_BATCH_MAX = 256;

/**
 * Opens a PAGE of rows with ONE engine call for its signatures (F7, `community-open-budget.md`),
 * where {@link openChannelMessage} row by row made one per row.
 *
 * **Every row gets exactly what {@link openChannelMessage} would have given it**, the same value or
 * the same typed throw, because both run the same three steps:
 * 1. {@link prepareChannelMessage} for every row, in order: the session, the floor, the salon, the
 *    author, the signature's presence and length - each failure kept as that row's outcome;
 * 2. ONE `verifySignatures` for every row that reached the check, each verdict handed back to its
 *    own row by position - one forged row refuses itself and nobody else;
 * 3. {@link finishChannelMessage} for every row, IN PAGE ORDER: the decrypt, then the replay claim -
 *    so the first row naming a key is still the one that keeps it.
 *
 * An engine call that FAILS (a broken bridge, never a signature that does not verify) is the outcome
 * of every row it carried and of no other, as it was each row's when each made its own call.
 */
export async function openChannelMessagePage(
  channelId: string,
  rows: readonly OpenableChannelMessage[]
): Promise<ChannelPageOpening[]> {
  const prepared: ({ ok: true; row: PreparedChannelMessage } | { ok: false; error: unknown })[] =
    [];
  for (const row of rows) {
    try {
      prepared.push({ ok: true, row: await prepareChannelMessage(channelId, row) });
    } catch (error) {
      prepared.push({ ok: false, error });
    }
  }

  // The rows that reached the signature check, by their position in the page.
  const waiting: { at: number; check: GraineSignatureCheck; engine: GraineSignatureEngine }[] = [];
  for (const [at, p] of prepared.entries()) {
    if (p.ok && p.row.kind === 'v2') {
      waiting.push({ at, check: p.row.open.check, engine: p.row.engine });
    }
  }
  const verdicts = new Map<number, GraineSignatureVerdict>();
  // A failed call is the outcome of ITS rows only: each batch stands alone, as each row's own call did.
  const engineFailures = new Map<number, unknown>();
  for (let from = 0; from < waiting.length; from += GRAINE_SIGNATURE_BATCH_MAX) {
    const slice = waiting.slice(from, from + GRAINE_SIGNATURE_BATCH_MAX);
    try {
      // One runtime, one engine: every row of the page was prepared against the same MLS service.
      // A broken engine contract is refused whole: a verdict handed to the wrong row is a forged
      // row shown, so nothing is believed from an answer of the wrong shape.
      const answer = requireGraineVerdicts(
        await slice[0].engine.verifySignatures(slice.map((w) => w.check)),
        slice.length
      );
      slice.forEach((w, k) => verdicts.set(w.at, answer[k]));
    } catch (error) {
      console.error(
        `[GRAINE] signature batch of ${rawChannelId(channelId).slice(0, 8)} failed, ${slice.length} row(s) left unread: ${String(error)}`
      );
      for (const w of slice) engineFailures.set(w.at, error);
    }
  }

  const out: ChannelPageOpening[] = [];
  for (const [i, p] of prepared.entries()) {
    if (!p.ok) {
      out.push(p);
      continue;
    }
    try {
      if (engineFailures.has(i)) throw engineFailures.get(i);
      out.push({ ok: true, bytes: await finishChannelMessage(p.row, verdicts.get(i)) });
    } catch (error) {
      out.push({ ok: false, error });
    }
  }
  return out;
}

/** A row ready for its signature check (v2), or one that opens without one (v1). */
type PreparedChannelMessage =
  | {
      kind: 'v2';
      row: OpenableChannelMessage & { senderSessionId: string; messageIndex: number };
      seed: Uint8Array;
      open: PreparedGraineV2Open;
      engine: GraineSignatureEngine;
    }
  | {
      kind: 'v1';
      row: OpenableChannelMessage & {
        senderSessionId: string;
        nonce: string;
        messageIndex: number;
      };
      seed: Uint8Array;
    };

/**
 * Everything {@link openChannelMessage} does before the signature check, with the same throws in
 * the same order: the row's fields, its session, the handover floor, then under a v2 session the
 * salon and the author against what the session was ENDORSED with, the signature's presence and
 * its length.
 *
 * The version belongs to the session, which came over MLS, so a server cannot downgrade the row by
 * dropping its signature: a v2 session's row with none is refused like a bad one.
 *
 * Nothing here logs: every refusal is a typed FAULT the caller reports once per page, at ERROR
 * (`reportUnreadableChannelMessage`), so a relabelled page is one line and not two hundred.
 */
async function prepareChannelMessage(
  channelId: string,
  row: OpenableChannelMessage
): Promise<PreparedChannelMessage> {
  const channel = rawChannelId(channelId);
  if (!row.senderSessionId || row.nonce === null || row.messageIndex === null) {
    throw new GraineSessionUnavailableError(row.senderSessionId ?? '(none)', channel);
  }

  const { storage, deviceKey, mlsService } = requireGraineRuntime(
    `cannot open a message of channel ${channel.slice(0, 8)}`
  );
  let session = cachedGraineSession(row.senderSessionId);
  if (!session) {
    session = await storage.getGraineSession(row.senderSessionId, deviceKey());
    if (session) cacheGraineSession(session);
  }
  if (!session) {
    // No signature means v1, and a v1 seed is refused on arrival (section 21.7): asking a peer for
    // it would fetch a seed this device then refuses, for every such row, for ever.
    if (!row.signature) throw new GraineV1SessionNotHeldError(row.senderSessionId, channel);
    throw new GraineSessionUnavailableError(row.senderSessionId, channel);
  }
  if (row.messageIndex < session.firstIndex) {
    throw new GraineBelowFirstIndexError(row.senderSessionId, row.messageIndex, session.firstIndex);
  }
  const typed = {
    ...row,
    senderSessionId: row.senderSessionId,
    nonce: row.nonce,
    messageIndex: row.messageIndex,
  };
  if (!session.v2) {
    return { kind: 'v1', row: typed, seed: fromBase64(session.seedB64) };
  }
  // The row's checks first, then the seed: the order the single open always took.
  const open = prepareV2Row(channel, typed, session, session.v2);
  return {
    kind: 'v2',
    row: typed,
    seed: fromBase64(session.seedB64),
    open,
    engine: mlsService.graineSignatureEngine(),
  };
}

/**
 * The checks a v2 row owes before its signature: the author and the salon the server names
 * against the session's endorsement, then the signature's presence and shape.
 */
function prepareV2Row(
  channel: string,
  row: OpenableChannelMessage & { senderSessionId: string; nonce: string; messageIndex: number },
  session: StoredGraineSession,
  v2: StoredGraineV2
): PreparedGraineV2Open {
  const sessionChannel = rawChannelId(session.channelId);
  if (sessionChannel !== channel) {
    throw new GraineChannelMismatchError(row.senderSessionId, channel, sessionChannel);
  }
  // Ids are compared as the rest of the client reads them, lowercased. The SIGNED header uses the
  // minter exactly as endorsed, so the case of the served id changes nothing it proves.
  if (row.senderId.toLowerCase() !== session.senderId.toLowerCase()) {
    throw new GraineAuthorMismatchError(row.senderSessionId, row.senderId, session.senderId);
  }
  if (!row.signature) {
    throw new GraineSignatureError('malformed-signature', 'message');
  }
  return prepareGraineV2Open(
    {
      channelId: session.channelId,
      sessionId: row.senderSessionId,
      minterUserId: session.senderId,
      index: row.messageIndex,
    },
    { ciphertext: row.ciphertext, nonce: row.nonce, signature: row.signature },
    fromBase64(v2.signingPublicKeyB64)
  );
}

/**
 * Everything {@link openChannelMessage} does after the signature check: a v2 row refused unless its
 * own verdict is `valid`, the decrypt, then the replay claim.
 */
async function finishChannelMessage(
  prepared: PreparedChannelMessage,
  verdict: GraineSignatureVerdict | undefined
): Promise<Uint8Array> {
  const { row } = prepared;
  let bytes: Uint8Array;
  if (prepared.kind === 'v2') {
    if (verdict === undefined) throw new GraineVerdictMissingError(row.senderSessionId);
    bytes = await finishGraineV2Open(prepared.seed, prepared.open, verdict);
  } else {
    bytes = await openWithGraine(prepared.seed, row.senderSessionId, row.messageIndex, {
      ciphertext: row.ciphertext,
      nonce: prepared.row.nonce,
    });
  }

  // AFTER the row authenticated, never before: a forged row claiming the key first would otherwise
  // be the one shown and the real one refused as its replay.
  const first = claimOpenedKey(row.senderSessionId, row.messageIndex, row.id);
  if (first !== null) {
    throw new GraineReplayError(row.senderSessionId, row.messageIndex, first);
  }
  return bytes;
}

/**
 * A follower's salon message the leader tab did not seal, for the typed reason it gave, and the member
 * reads the sentence of that reason (`sealUnavailableMessage`).
 *
 * NOT ALWAYS "nothing happened": with `leader-gone` the leader died WHILE sealing, after which it may
 * already have minted and distributed a new seed (the seal itself is in nothing that left: the
 * sealed message was never handed back, so no row was posted). A retry is safe - the message keeps
 * its `messageId`, and the server deduplicates a row posted twice under it; a seed minted for nothing
 * is a rotation, never a loss. Every other refusal ran nothing.
 */
export class GraineSealHandoverRefusedError extends GraineSealUnavailableError {
  constructor(
    readonly channelId: string,
    readonly refusal: DelegationRefusal
  ) {
    super(
      `[GRAINE] the leader tab did not seal for channel ${channelId.slice(0, 8)} (${refusal})`,
      refusal === 'leader-gone'
        ? 'main-tab-gone'
        : refusal === 'leader-unavailable'
          ? 'main-tab-unavailable'
          : refusal === 'not-delegable'
            ? 'main-tab-not-delegable'
            : 'main-tab-failed'
    );
    this.name = 'GraineSealHandoverRefusedError';
  }
}

/**
 * Thrown by {@link sealChannelMessage} run as a leader's executor in a tab that no longer leads:
 * module-private, because only the executor catches it - and answers its follower `unsent`.
 */
class SealRunLeadLostError extends Error {
  constructor(readonly channelId: string) {
    super(
      `[GRAINE] the seal for channel ${channelId.slice(0, 8)} was run for a follower in a tab that no longer leads - not handed on`
    );
    this.name = 'SealRunLeadLostError';
  }
}

/**
 * Whether a reservation failed because this tab stopped leading inside it: its session write was
 * refused at the put, or the seed it distributes was refused by `sendMessage` as `lead-lost`.
 */
function isLeadLostDuringReservation(e: unknown): boolean {
  return (
    e instanceof StoreWriteRefusedError ||
    (e instanceof FollowerTabSendError && e.refusal === 'lead-lost')
  );
}

/** The follower half of {@link sealChannelMessage}: the leader seals, this tab posts. */
async function sealOnLeaderTab(
  channel: string,
  payload: Uint8Array,
  postIfAdopted: SalonPost | undefined
): Promise<SealedChannelMessage> {
  const answer = await mlsGestureHost().handOver({
    kind: 'seal-salon-message',
    channelId: channel,
    payload: await sealForHandover(payload),
    ...(postIfAdopted ? { postIfAdopted } : {}),
  });
  if (answer.status === 'refused') {
    console.warn(
      `[SEND] seal of a message for channel ${channel.slice(0, 8)} handed to the leader tab ended ${answer.reason}`
    );
    throw new GraineSealHandoverRefusedError(channel, answer.reason);
  }
  if ('gate' in answer.value) {
    // The leader's OWN salon gate refused (it waited on it exactly as a single tab does): the salon
    // will not load there without something new happening. Nothing was sealed.
    console.warn(
      `[SEND] channel ${channel.slice(0, 8)} cannot be loaded in the leader tab (reason=${answer.value.gate}) - nothing sealed`
    );
    throw new SalonNotLoadableError(answer.value.gate);
  }
  if ('unopened' in answer.value) {
    console.warn(
      `[SEND] the leader tab could not open this tab's message for channel ${channel.slice(0, 8)}: the device key changed - nothing sealed`
    );
    throw new GraineSealUnavailableError(
      `[GRAINE] the leader tab could not open the message for channel ${channel.slice(0, 8)} (device key changed)`,
      'main-tab-key-changed'
    );
  }
  if ('unsent' in answer.value) {
    console.warn(
      `[SEND] the leader tab lost the lead before sealing this tab's message for channel ${channel.slice(0, 8)} - nothing sealed`
    );
    throw new GraineSealUnavailableError(
      `[GRAINE] the leader tab lost the lead before sealing for channel ${channel.slice(0, 8)}`,
      'main-tab-lead-lost'
    );
  }
  if ('unavailable' in answer.value) {
    // The leader's own refusal, said by it where it was decided; carried here as the same type.
    throw new GraineSealUnavailableError(
      `[GRAINE] the leader tab cannot seal for channel ${channel.slice(0, 8)} (${answer.value.unavailable})`,
      answer.value.unavailable
    );
  }
  console.debug(`[SEND] message for channel ${channel.slice(0, 8)} sealed by the leader tab`);
  return answer.value.sealed;
}

/** The leader half: seals a follower's salon message on this tab's own Graine session. */
export const salonSealExecutors: Pick<DelegatedCommitExecutors, 'seal-salon-message'> = {
  'seal-salon-message': async (op, run) => {
    const payload = await openHandedOver(op.payload);
    if (!payload) {
      console.warn(
        `[SEND] a follower's message for channel ${op.channelId.slice(0, 8)} does not open under this device key (changed since it was sealed) - not sealed`
      );
      return { unopened: 'device-key-changed' };
    }
    // THE LEADER'S OWN SEND GATE, exactly as a single tab waits on it (`deliverSalonSend`): a main
    // tab just reloaded has not listed its salons yet, and sealing then would refuse a message a
    // single tab would have held. The follower's record stays pending meanwhile; only the gate's
    // `refused` is an answer.
    const gate = await whenSalonSendable(op.channelId);
    if (gate.kind === 'refused') {
      console.warn(
        `[SEND] a follower's message for channel ${op.channelId.slice(0, 8)} not sealed: this tab's salon gate refused (reason=${gate.reason})`
      );
      return { gate: gate.reason };
    }
    // THE LEAD CAN LEAVE THIS TAB AT ANY AWAIT OF THE RUN (a freeze, a handover to a visible tab),
    // and the run then answers `unsent` BY VALUE - nothing handed on, nothing at error:
    // - before the seal began (the open, the gate): the seal, run AS THE EXECUTOR, refuses at its
    //   entry instead of delegating (`SealRunLeadLostError`);
    // - inside it (the reservation, a seed's distribution and endorsement, the mirror, the seal):
    //   a distribution's `sendMessage` refuses by type (`FollowerTabSendError` `lead-lost`, nothing
    //   posted), the reservation's write refuses by type (`StoreWriteRefusedError`, nothing written,
    //   through the seal's `mayWrite`), and a seal that completed is read against the lead ONCE, at
    //   its end. The loss is monotonic (`lostLeadSinceLoad`), so that read answers for every await: a
    //   message sealed by a tab that stopped leading somewhere in between is dropped, never handed
    //   back to be posted. What it reserved or distributed only leaves an index unused or a seed spare.
    // Every other failure still throws: a defect, said at error.
    const leadLeft = () => {
      console.warn(
        `[SEND] a follower's message for channel ${op.channelId.slice(0, 8)} not sealed for it: the lead left this tab during the run - nothing handed back, the follower is told`
      );
      return { unsent: 'lead-lost' as const };
    };
    try {
      const sealed = await sealChannelMessage(op.channelId, payload, { asExecutor: true });
      if (!mlsGestureHost().runsHere()) return leadLeft();
      if (run?.adopted && op.postIfAdopted) {
        // THE PAGE THAT ASKED WAS RELOADED (`tabCommitDelegation.onAdoption`): nobody is left to post
        // what is sealed, and no queue of that page sends it again - so the leader posts it, with
        // what that page would have posted it with.
        await postSealedChannelMessage(op.channelId, sealed, op.postIfAdopted);
        console.debug(
          `[SEND] message for channel ${op.channelId.slice(0, 8)} sealed and posted for a reloaded page`
        );
        return { sealed };
      }
      console.debug(
        `[SEND] message for channel ${op.channelId.slice(0, 8)} sealed for a follower tab`
      );
      return { sealed };
    } catch (e) {
      // A seal this tab cannot make is an ANSWER (typed, already said where it was decided), never
      // the request's `failed`.
      if (e instanceof GraineSealUnavailableError) return { unavailable: e.reason };
      if (e instanceof SealRunLeadLostError || isLeadLostDuringReservation(e)) {
        return leadLeft();
      }
      throw e;
    }
  },
};
