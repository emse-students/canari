/**
 * A VISIBLE NOTICE - "X added Y", "X renamed the group", "X changed the photo", "X removed Y" - IS ONE
 * ROW, UNDER ONE ID, ON EVERY DEVICE OF EVERY MEMBER, THE ACTING DEVICE INCLUDED.
 *
 * Every other device writes the row from the frame it receives (`systemMessageHandler.ts` live,
 * `historySystemEvents.ts` from the archive), under the id the sender minted (`mkVisibleSystem`).
 * MLS never hands a device its own application message, so the ACTING device never received one:
 * it held no row, its history state key differed from every other member's, the reconciliation's
 * diff relayed the notice back, and the device marked it unverified - a row authored by nobody
 * cannot carry an author proof. Writing it here, under the SAME minted id, once the frame is
 * accepted, is the primary path the channel invitation card already takes
 * (`inviteMemberToChannel`): every device then holds the same row and there is nothing to relay.
 *
 * `visibleNoticeContent` is the ONE rendering of these four events, used by the acting device, the
 * live handler and the archive replay, so the three cannot draw the same event differently.
 *
 * @see docs/wiki/protocols/history-reconciliation.md#the-acting-device-writes-its-own-notice
 */
import { sendFrameFromThisTab } from '$lib/mls-client/frameFromAnyTab';
import {
  checkRecordedAuthorship,
  recordOwnAuthorship,
  type RecordedAuthorship,
} from '$lib/crypto/messageAuthorship';
import { sameDeviceIdentity } from '$lib/mls-client/leafIdentity';
import type { IMlsService } from '$lib/mlsService';
import { encodeAppMessage, mkVisibleSystem } from '$lib/proto/codec';
import { mkNoticeEnvelope, parseEnvelope, serializeEnvelope, type NoticeSpec } from '$lib/envelope';
import { noticeText, noticeUserIds } from './noticeText';
import type { AddMessageToChatOptions, Conversation } from '$lib/types';
import { GROUP_NAME_REFUSAL_TEXT, ownRenameFromRelay, sameShownName } from './groupName';
import { knownDisplayNameOrId, resolveDisplayNames } from '$lib/utils/users/displayName';
import { SYSTEM_SENDER_ID } from './messageUtils';
import { isRawId } from './rawId';
import { parseHistoryGrant } from './historyGrant';

/** The visible events whose notice every member's device draws, the actor's included. */
export type VisibleNoticeEvent =
  | 'memberAdded'
  | 'memberRemoved'
  | 'groupRenamed'
  | 'groupImageChanged'
  | 'historyGranted';

/** Writes a row into a conversation - `addMessageToChat`, as every caller already holds it. */
export type NoticeWriter = (
  senderId: string,
  content: string,
  contactName: string,
  options?: AddMessageToChatOptions
) => Promise<void>;

/** Where the acting device writes its own copy of a notice. */
export interface OwnNotice {
  /** The conversation's key in the conversations map. */
  contactName: string;
  /** The acting user, as the receivers will read the frame's sender. */
  actor: string;
  addMessageToChat: NoticeWriter;
}

/** The users a `memberAdded` payload names, in either shape a sender has written. */
function addedUsersOf(data: Record<string, unknown>): string[] {
  if (Array.isArray(data.newUsers)) return data.newUsers.map(String);
  return data.newUser ? [String(data.newUser)] : [];
}

/**
 * The structured fact of a visible notice, or `null` when its payload names nothing to draw (a rename
 * with no name, a removal with no target, an addition of nobody) - the same verdicts the receivers apply.
 */
export function visibleNoticeSpec(
  event: VisibleNoticeEvent,
  data: Record<string, unknown>,
  actor: string
): NoticeSpec | null {
  switch (event) {
    case 'groupRenamed':
      return data.newName ? { event, actor, name: String(data.newName) } : null;
    case 'groupImageChanged': {
      const hasImage = typeof data.imageMediaId === 'string' && data.imageMediaId;
      return { event: hasImage ? 'groupPhotoChanged' : 'groupPhotoRemoved', actor };
    }
    case 'memberRemoved':
      return data.targetUser ? { event, actor, targets: [String(data.targetUser)] } : null;
    case 'memberAdded': {
      const users = addedUsersOf(data);
      return users.length ? { event, actor, targets: users } : null;
    }
    case 'historyGranted': {
      // Drawn only when the grant is the SENDER's own (`parseHistoryGrant`): a member naming another
      // member as the granter draws nothing, so no notice can put a grant in someone else's name.
      const read = parseHistoryGrant(data, actor);
      return 'grant' in read
        ? { event, actor, targets: [read.grant.newcomer], since: read.grant.since }
        : null;
    }
  }
}

/**
 * The CONTENT a notice row is stored with: a system envelope carrying the sentence (fallback) AND the
 * ids it names, so the renderer draws the names live and a name unknown at write time is not frozen
 * into the row. `null` when the payload names nothing.
 */
export async function visibleNoticeContent(
  event: VisibleNoticeEvent,
  data: Record<string, unknown>,
  actor: string
): Promise<string | null> {
  const spec = visibleNoticeSpec(event, data, actor);
  if (!spec) return null;
  return noticeContent(spec, await resolveDisplayNames(noticeUserIds(spec)));
}

/** A notice row's stored content from its spec and a name lookup. */
export function noticeContent(spec: NoticeSpec, nameOf: (userId: string) => string): string {
  return serializeEnvelope(mkNoticeEnvelope(noticeText(spec, nameOf), spec));
}

/** The departure notice of `leaver`, as stored content (the live handler's). */
export async function memberLeftContent(leaver: string): Promise<string> {
  const spec: NoticeSpec = { event: 'memberLeft', actor: leaver };
  return noticeContent(spec, await resolveDisplayNames([leaver]));
}

/**
 * {@link visibleNoticeContent} drawn from the names this device already holds - NO ROUND TRIP
 * (`knownDisplayNameOrId`). The archive walk's: it draws a notice under its page's row mark, which
 * never spans a request (rows before ratchet, review of #4505). A name not held stays an id, which
 * the hex-id pass names once the row is stored and the renderer names from the notice's ids.
 */
export function visibleNoticeContentKnown(
  event: VisibleNoticeEvent,
  data: Record<string, unknown>,
  actor: string
): string | null {
  const spec = visibleNoticeSpec(event, data, actor);
  return spec ? noticeContent(spec, knownDisplayNameOrId) : null;
}

/** {@link memberLeftContent} with no round trip - see {@link visibleNoticeContentKnown}. */
export function memberLeftContentKnown(leaver: string): string {
  return noticeContent({ event: 'memberLeft', actor: leaver }, knownDisplayNameOrId);
}

/**
 * The dating options of a derived row (a notice, a call record): the instant it is stamped with and,
 * when known, the server's acceptance that orders it (`messageTime`).
 */
export interface EventTime {
  timestamp: Date;
  serverTimestamp?: number;
}

/**
 * WHEN A NOTICE DRAWN FROM A RECEIVED FRAME HAPPENED: the dating options of its row, or `null` when
 * nothing durable dates it.
 *
 * A notice is a row like any other in the timeline, so it is dated exactly as a received text frame
 * is (`appMsgToEnvelope` + `serverTimestamp` in `setupMessageHandler`): `timestamp` is the frame's own
 * `sentAt` (minted by `mkVisibleSystem`), the server's acceptance standing in for an older frame that
 * carries none, and `serverTimestamp` is the server's acceptance - the key the conversation is
 * ordered by (`messageTime`).
 *
 * WHY THIS EXISTS. The live handler wrote notices with no date at all, so `addMessageToChat` dated
 * them with THIS DEVICE'S CLOCK at the moment it processed the frame. A device that drained the
 * frame hours late - a phone opening a group for the first time after a conversation had happened in
 * it - drew "X added A, B" BELOW every message that followed the addition (owner, v1.6.0, 2026-11-01).
 * When this device learnt of an event is not when the event happened, so the local clock is never a
 * candidate here, not even as a last resort: `null` says no instant is known, and the caller refuses
 * to draw rather than draw a row in the wrong place.
 *
 * @param sentAtMs the frame's `sentAt` (Unix ms), undefined for a frame that carries none
 * @param serverAtMs the server's acceptance of the frame (`queuedCreatedAt`), when the delivery said
 */
export function receivedNoticeTime(
  sentAtMs: number | undefined,
  serverAtMs: number | undefined
): EventTime | null {
  const valid = (ms: number | undefined): ms is number =>
    typeof ms === 'number' && Number.isFinite(ms) && ms > 0;
  const server = valid(serverAtMs) ? serverAtMs : undefined;
  const stamped = valid(sentAtMs) ? sentAtMs : server;
  if (stamped === undefined) return null;
  return {
    timestamp: new Date(stamped),
    ...(server !== undefined ? { serverTimestamp: server } : {}),
  };
}

/**
 * What a sent notice frame came to: the server's acceptance time, the `sentAt` it carried and the
 * `messageId` it was sent under (the id the server keeps its receipt by).
 */
export type SentNotice = { receivedAt: number | null; sentAt: number; messageId: string };

/**
 * The proof to keep beside the acting device's own row, or `undefined`. CHECKED BEFORE IT IS KEPT:
 * a wrong proof beside a real body makes a restoring device that holds an anchored pin REFUSE a real
 * notice as forged (charter principle 2), where no proof only marks it. So it must decode, name this
 * very device and verify under its key. Never throws: the frame is already delivered.
 */
async function verifiedOwnProof(
  mlsService: IMlsService,
  groupId: string,
  actor: string,
  body: Uint8Array,
  proof: Uint8Array
): Promise<RecordedAuthorship | undefined> {
  const drop = (why: string): undefined => {
    console.error(
      `[NOTICE] the author proof of this device's own notice in ${groupId.slice(0, 8)}… is not kept: ${why}`
    );
    return undefined;
  };
  try {
    const recorded = recordOwnAuthorship(body, proof, groupId);
    const check = await checkRecordedAuthorship(mlsService, groupId, recorded);
    if (check.kind !== 'verified') return drop(check.why);
    if (!sameDeviceIdentity(check.author, `${actor}:${mlsService.getDeviceId()}`)) {
      return drop('it names another device than this one');
    }
    return recorded;
  } catch (e) {
    return drop(`it could not be checked: ${String(e).slice(0, 120)}`);
  }
}

/**
 * Sends a visible notice frame and, once the delivery service has ACCEPTED it, writes the acting
 * device's own row under the id the frame carries.
 *
 * The text is rendered BEFORE the send (a name may be a profile fetch, which delays the frame and
 * never throws), and the row written right after it, so only that local write sits between the send
 * and whatever the caller does next (an MLS checkpoint follows the `memberAdded` send). A kill in that
 * window loses the row here; the digest diff brings it back once, marked unverified (accepted - see
 * the wiki). The row is written with `soleWriter`, so a bulk drain never defers it into a buffer that
 * can be discarded unflushed. The row is written only once the send resolved: a frame that never left reaches no member,
 * and a row only this device holds is the same divergence in the other direction. A failed SEND
 * throws to the caller, which owns what a lost notice means for its action (all of them go on
 * without it). A failed LOCAL WRITE is a different fact - the members have the notice, this device
 * does not - so it is logged here under its own line and never thrown as a send failure.
 *
 * `own` is absent where the acting user's devices deliberately draw nothing - a departure or a
 * deletion, whose conversation this device is about to drop - so no device of that user holds the
 * row and there is still nothing to diverge.
 *
 * Returns the server's acceptance time of the frame (`null` when the answer named none) - the
 * instant every member's copy is dated by, which a rename dates its own row with (`groupName.ts`) -
 * and the `sentAt` the frame carries, which every receiver bounds that time by: the sender runs the
 * same bound on its own frame (`renameGroupAndBroadcast`).
 *
 * `minted` re-sends a frame whose first send got no answer under the id and `sentAt` it was minted
 * with (`resendPendingRename`): every device then holds one notice, under one id, whichever copy
 * reached it.
 */
export async function sendVisibleNotice(
  mlsService: IMlsService,
  groupId: string,
  event: VisibleNoticeEvent | 'memberLeft' | 'groupDeleted',
  payload: Record<string, unknown>,
  own?: OwnNotice,
  minted?: { messageId: string; sentAt: number }
): Promise<SentNotice> {
  // A re-send is the SAME frame - the id and sentAt of the first - so the members draw one notice.
  const frame = minted
    ? { ...mkVisibleSystem(event, JSON.stringify(payload)), ...minted }
    : mkVisibleSystem(event, JSON.stringify(payload));
  const noOwnRow = event === 'memberLeft' || event === 'groupDeleted' || !own;
  const text = noOwnRow ? null : await visibleNoticeContent(event, payload, own.actor);
  // From whichever tab acts: a follower's gesture hands its notice to the leader (`frameFromAnyTab`).
  // The frame's own id rides the send (and the hand-over to the leader tab): the server keeps a
  // receipt of it, which is what dates a group picture statement made next to this frame.
  const bytes = encodeAppMessage(frame);
  const sent = await sendFrameFromThisTab(mlsService, groupId, bytes, {
    messageId: frame.messageId,
    wantsAuthorProof: !noOwnRow,
  });
  if (noOwnRow)
    return { receivedAt: sent.receivedAt, sentAt: frame.sentAt, messageId: frame.messageId };
  if (text === null) {
    console.warn(
      `[NOTICE] ${event} sent in ${groupId.slice(0, 8)}… names nothing to draw - no row written here, and none on the members' devices`
    );
    return { receivedAt: sent.receivedAt, sentAt: frame.sentAt, messageId: frame.messageId };
  }
  // THE ACTING DEVICE'S COPY GETS THE SERVER TIME every member's copy carries, exactly as an own
  // text row gets it from its send (`patchServerTimestamp` in the outbox): MLS never hands this
  // device its frame back, so the send's answer is the only place it can come from. Without it the
  // row was ordered by `sentAt` on this device and by the server's acceptance everywhere else.
  if (sent.receivedAt === null) {
    console.error(
      `[NOTICE] ${event} sent in ${groupId.slice(0, 8)}… but the server answered no receive time - this device's own row ${frame.messageId.slice(0, 8)} is ordered by its sentAt alone, unlike every member's copy`
    );
  }
  // THE FRAME'S OWN SIGNATURE STAYS WITH THE ACTING DEVICE'S ROW TOO, as on every member's
  // (`writeNotice`): a bundle relays it, and a device restoring the row verifies the signed event
  // instead of marking the notice unverified. The row id is the signed frame's id, and every event
  // that reaches here is redrawable (`isRedrawableNoticeEvent`).
  const authorship = sent.authorProof
    ? await verifiedOwnProof(mlsService, groupId, own.actor, bytes, sent.authorProof)
    : undefined;
  if (!authorship) {
    console.warn(
      `[NOTICE] ${event} in ${groupId.slice(0, 8)}… has no usable author proof - this device's own row is written without one, and a device restoring it from this device marks it unverified`
    );
  }
  try {
    await own.addMessageToChat(SYSTEM_SENDER_ID, text, own.contactName, {
      isSystem: true,
      ...(authorship ? { authorship } : {}),
      messageId: frame.messageId,
      timestamp: new Date(frame.sentAt),
      ...(sent.receivedAt !== null ? { serverTimestamp: sent.receivedAt } : {}),
      // Never deferred into a drain's buffer: nothing will ever write this row again.
      soleWriter: true,
    });
  } catch (e) {
    console.error(
      `[NOTICE] ${event} was DELIVERED in ${groupId.slice(0, 8)}… but this device's own row ${frame.messageId.slice(0, 8)} was not written - the members hold it and this device does not: ${String(e).slice(0, 120)}`
    );
    return { receivedAt: sent.receivedAt, sentAt: frame.sentAt, messageId: frame.messageId };
  }
  console.debug(
    `[NOTICE] ${event} written on the acting device in ${groupId.slice(0, 8)}… as ${frame.messageId.slice(0, 8)} - the id every member's device writes`
  );
  return { receivedAt: sent.receivedAt, sentAt: frame.sentAt, messageId: frame.messageId };
}

/**
 * The user whose RENAME this device holds a notice of: the actor of a stored `groupRenamed` notice
 * naming `name`, dated by the server at exactly `at` - the instant the rename's frame dated the row
 * by, carried by the notice row it drew. `null` when no stored notice says so (a rename read before
 * notices carried their actor, or a row collected since). What backfills `nameRenamedBy` on a row
 * dated before the author was stored beside the name (sealed-names.md, "the answer").
 */
export function renameAuthorFromNotices(
  rows: ReadonlyArray<{ content: string; serverTimestamp?: number }>,
  name: string,
  at: number
): string | null {
  for (const row of rows) {
    if (row.serverTimestamp !== at) continue;
    const envelope = parseEnvelope(row.content);
    if (envelope.kind !== 'system' || envelope.notice?.event !== 'groupRenamed') continue;
    if (envelope.notice.name === name && envelope.notice.actor) return envelope.notice.actor;
  }
  return null;
}

/**
 * Whether a `groupNamed` statement or answer that turned `before` into `after` draws the rename
 * notice naming its sender (sealed-names.md): whenever it CHANGES the name shown - any member can
 * send one, and a change with no trace is a forgery nobody sees - EXCEPT over a newly invited
 * member's PLACEHOLDER (owner, 2026-11-20): an undated, non-empty name that is a raw id (`isRawId`)
 * or the group's own id, which the Welcome and the push write. No member chose it; that device is
 * learning the name. An undated list name or an empty one is NOT exempt: a statement changing it
 * during the rollout, or naming an unnamed group, is exactly the change a forger would make. An
 * honest restatement draws nothing anyway - it does not change the name.
 */
export function nameChangeNoticeDue(
  before: Pick<Conversation, 'id' | 'name' | 'nameAt'>,
  after: Pick<Conversation, 'name'>
): boolean {
  const shown = before.name.trim();
  if (sameShownName(after.name, before.name)) return false;
  const placeholder =
    before.nameAt === undefined && shown !== '' && (isRawId(shown) || shown === before.id);
  return !placeholder;
}

/** The name a stored rename notice says the group was renamed to, or `undefined` for any other row. */
export function renamedToOf(content: string): string | undefined {
  const envelope = parseEnvelope(content);
  return envelope.kind === 'system' && envelope.notice?.event === 'groupRenamed'
    ? envelope.notice.name
    : undefined;
}

/**
 * The heal of a rename whose fate this device never learnt (`ownRenameFromRelay`), run on the rows a
 * history bundle adds - live and replayed, one rule. Returns the row to write, or `null` when no
 * relayed row is one of this device's own rename frames; says what it did either way it acts.
 */
export function ownRenameSettledByRelay(
  convo: Conversation,
  rows: ReadonlyArray<{ id: string; content: string; serverTimestamp?: number }>,
  relayer: string,
  log: (msg: string) => void,
  userId: string
): Conversation | null {
  const settled = ownRenameFromRelay(
    convo,
    rows.map((r) => ({
      id: r.id,
      ...(typeof r.serverTimestamp === 'number' ? { serverTimestamp: r.serverTimestamp } : {}),
      renamedTo: renamedToOf(r.content),
    })),
    userId
  );
  if (!settled) return null;
  const what = `own rename ${settled.frame.messageId.slice(0, 8)} in ${convo.id.slice(0, 8)}…`;
  if ('refused' in settled) {
    console.error(
      `[GROUP_NAME] ${what}: the copy ${relayer.slice(0, 8)} relayed is not taken - ${settled.refused === 'other-name' ? 'it names another name under that id' : GROUP_NAME_REFUSAL_TEXT[settled.refused]}`
    );
    return null;
  }
  log(
    `[GROUP_NAME] ${what} landed, proven by the copy ${relayer.slice(0, 8)} relayed - ${settled.outcome === 'applied' ? 'the name taken at the time the members hold it' : 'a later name stands, as for every member'}`
  );
  return settled.row;
}
