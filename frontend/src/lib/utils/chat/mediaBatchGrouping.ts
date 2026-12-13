import type { ChatMessage, MessageReaction } from '$lib/types';
import { parseEnvelope } from '$lib/envelope';
import { isReelMessage } from '$lib/reels/chatReel';
import type { MediaRef } from '$lib/media';
import { isMediaBatch } from '$lib/mediaBatch';
import { isMessageGroupRow, type MessageGroup } from '$lib/utils/messageGrouping';
import { mergeReactions } from '$lib/utils/chat/messageReactions';
import type { SharedMediaItem } from '$lib/utils/chat/sharedContent';
import { Log } from '$lib/utils/Log';
import { validMediaSize } from '$lib/utils/mediaFrame';
import { normalizedAspectRatio } from '$lib/utils/mediaLayout';

/** One stack of the thread: the messages of one send, drawn as a single item. */
export interface MediaBatchStack {
  /** The first message of the run: the one the thread renders and every action targets. */
  leadId: string;
  /** Every member, in thread order, the lead first. At least 2. */
  members: Array<{ message: ChatMessage; media: MediaRef }>;
}

/** What the thread draws: the rows without the stack members hidden behind a lead, and the stacks. */
export interface CollapsedThread {
  rows: MessageGroup[];
  /** By lead message id. */
  stacks: Map<string, MediaBatchStack>;
}

/** The statuses that leave a message out of a stack: it needs its own bubble's retry or notice. */
const OWN_BUBBLE_STATUSES: ReadonlySet<string> = new Set(['error', 'unconfirmed']);

/**
 * The media of a message that may be drawn as a sheet of a stack, with its batch id, or null.
 *
 * Only a photo or a video that declares a whole batch qualifies. A deleted message, a system row, a
 * CanaReel and a message whose send failed all stay ordinary rows: a tombstone and a retry button
 * belong to ONE message, and a stack would hide them.
 */
export function stackableMedia(message: ChatMessage): (MediaRef & { batchId: string }) | null {
  if (message.isDeleted || message.isSystem) return null;
  if (message.status && OWN_BUBBLE_STATUSES.has(message.status)) return null;
  // A cheap text test first: most rows of a long thread are plain text and never reach the parse.
  if (!message.content.includes('"batchId"')) return null;
  const envelope = parseEnvelope(message.content);
  if (envelope.kind !== 'media') return null;
  const media = envelope.media;
  if (media.type !== 'image' && media.type !== 'video') return null;
  if (isReelMessage(media) || !isMediaBatch(media)) return null;
  return media as MediaRef & { batchId: string };
}

/** The key two rows share when they belong to one run (same sender, same send), or '' for no run. */
function runKey(message: ChatMessage, media: { batchId: string }): string {
  return `${message.senderId}\u0000${media.batchId}`;
}

/** The run key of one row of the thread, or '' when it cannot be part of a stack. */
function runKeyOf(group: MessageGroup): string {
  if (!isMessageGroupRow(group)) return '';
  const media = stackableMedia(group.message);
  return media ? runKey(group.message, media) : '';
}

/**
 * The slice `[start, end)` of `groups`, widened at both ends so it never cuts a run of one send.
 *
 * Grouping must not depend on where a render window happens to end: a window starting on the second
 * photo of a send would make THAT photo the lead (a new row key, a new reaction target), and one
 * ending on the third of four would draw a smaller stack. The window grows to the run's own first and
 * last row instead, so `collapseMediaBatches` on the result sees every run whole.
 */
export function sliceAlignedToBatchRuns(
  groups: readonly MessageGroup[],
  start: number,
  end: number
): MessageGroup[] {
  let from = Math.max(0, Math.min(start, groups.length));
  let to = Math.max(from, Math.min(end, groups.length));
  const startKey = from < groups.length ? runKeyOf(groups[from]) : '';
  while (startKey && from > 0 && runKeyOf(groups[from - 1]) === startKey) from -= 1;
  const endKey = to > 0 ? runKeyOf(groups[to - 1]) : '';
  while (endKey && to < groups.length && runKeyOf(groups[to]) === endKey) to += 1;
  if (from !== start || to !== end) {
    Log.d('mediaBatch', `window [${start},${end}) widened to [${from},${to}) to keep a send whole`);
  }
  return groups.slice(from, to);
}

/**
 * Collapses each RUN of consecutive messages of one send into a single stack.
 *
 * A run is consecutive message rows with the same sender and the same batch id: a separator, another
 * member's message or a row that cannot be stacked ends it, so two separate sends (two ids) are never
 * merged and no clock is read. A run of one is no stack (the lone photo draws as an ordinary media).
 * The lead stays in `rows`; the other members are dropped, so the thread's neighbour logic (avatars,
 * sender name, grouping position) sees the stack as one message.
 */
export function collapseMediaBatches(groups: readonly MessageGroup[]): CollapsedThread {
  const rows: MessageGroup[] = [];
  const stacks = new Map<string, MediaBatchStack>();
  let open: MediaBatchStack | null = null;
  let openKey = '';

  const close = () => {
    if (open && open.members.length >= 2) {
      stacks.set(open.leadId, open);
      Log.d('mediaBatch', `stack of ${open.members.length} under ${open.leadId.slice(0, 8)}`);
    }
    open = null;
    openKey = '';
  };

  for (const group of groups) {
    if (!isMessageGroupRow(group)) {
      close();
      rows.push(group);
      continue;
    }
    const media = stackableMedia(group.message);
    const key = media ? runKey(group.message, media) : '';
    if (media && open && key === openKey) {
      open.members.push({ message: group.message, media });
      continue;
    }
    close();
    rows.push(group);
    if (media) {
      open = { leadId: group.message.id, members: [{ message: group.message, media }] };
      openKey = key;
    }
  }
  close();
  return { rows, stacks };
}

/**
 * Member message id -> the lead id of its stack, for the members that are NOT the lead. Such a row is
 * in the thread's message list but is never drawn: its photo lives in the lead's `msg-` element, so
 * a measure that wants the row's box asks for the lead's (see {@link boxElementId}).
 */
export function stackLeadOfMembers(groups: readonly MessageGroup[]): Map<string, string> {
  const leads = new Map<string, string>();
  for (const stack of collapseMediaBatches(groups).stacks.values()) {
    for (const { message } of stack.members) {
      if (message.id !== stack.leadId) leads.set(message.id, stack.leadId);
    }
  }
  return leads;
}

/** The DOM id of the element that carries message `id`: its stack lead's when it is a hidden member. */
export function boxElementId(id: string, leadOfMember: ReadonlyMap<string, string>): string {
  return `msg-${leadOfMember.get(id) ?? id}`;
}

/**
 * The viewer's items for a stack: its members that already name a blob, in thread order. A member
 * still uploading (no `mediaId` yet) has nothing the viewer could open.
 */
export function stackViewerItems(stack: MediaBatchStack): SharedMediaItem[] {
  return stack.members
    .filter(({ media }) => media.mediaId !== '')
    .map(({ message, media }) => ({
      messageId: message.id,
      senderId: message.senderId,
      timestamp: message.timestamp.getTime(),
      media,
      ...(message.mediaPurgedAt ? { purgedAt: message.mediaPurgedAt } : {}),
    }));
}

/** True when some member of the stack is still on its way (queued or sending). */
export function stackInFlight(stack: MediaBatchStack): boolean {
  return stack.members.some(
    ({ message, media }) =>
      message.status === 'pending' || message.status === 'sending' || media.mediaId === ''
  );
}

/**
 * What the pill shows: the larger of the members drawn and the count the sender declared, so a send
 * of four still reads "4" while a member has not arrived yet (or after one was deleted on its own).
 */
export function stackCount(stack: MediaBatchStack): number {
  return Math.max(stack.members.length, stack.members[0]?.media.batchCount ?? 0);
}

/** The widest half-opening of the fan in degrees (a stack of 4 or more): the cards fill [-M, +M], the front photo at +M. */
export const STACK_FAN_MAX_ANGLE = 14;

/** What each extra card adds to the half-opening, in degrees: a pair stays nearly straight, a pile fans out. */
const STACK_FAN_ANGLE_PER_CARD = 4;

/** How far the fan opens on hover or while pressed: the angle multiplier the CSS variable `--s` takes. */
export const STACK_FAN_SPREAD = 1.7;

/** The most cards the fan draws: the front photo and up to three behind it. The pill says the rest. */
const STACK_FAN_MAX_CARDS = 4;

/** The width of one card of the fan, in px (`w-48`): narrow enough for the fan to fit a phone bubble. */
export const STACK_CARD_WIDTH = 192;

/** The tallest a card of the fan may be, in px (`max-h-56`): a tall photo is cropped, the fan stays bounded. */
const STACK_CARD_MAX_HEIGHT = 224;

/** One decorative card behind the front media of a stack. */
export interface StackSheet {
  /** 1 = just behind the front media; the deepest card has the highest depth. */
  depth: number;
  /** Its angle at rest, in degrees (the spread multiplies it). */
  angle: number;
  /** The CSS transform: the angle scaled by the `--s` variable, identical on every draw and platform. */
  transform: string;
}

/** The CSS transform of a card at `angle` degrees at rest; `--s` is 1 at rest and the spread when open. */
export function stackFanTransform(angle: number): string {
  return `rotate(calc(${angle}deg * var(--s, 1)))`;
}

/**
 * The half-opening M of the fan for a stack of `count` media (owner, 2026-12-13: 14 degrees was too
 * much for two photos): 6 for 2, 10 for 3, 14 from 4 on. The cards fill [-M, +M], the front at +M.
 */
export function stackFanMaxAngle(count: number): number {
  const n = stackCardCount(count);
  return Math.min(STACK_FAN_MAX_ANGLE, STACK_FAN_ANGLE_PER_CARD * n - 2);
}

/** The cards drawn for a stack of `count` media: the front one and up to three behind it. */
function stackCardCount(count: number): number {
  return Math.max(1, Math.min(Math.floor(count), STACK_FAN_MAX_CARDS));
}

/**
 * The cards to draw behind the front media of a stack of `count` media, DEEPEST FIRST so the DOM
 * order is the paint order. With n = min(count, 4) cards, card j (0 = leftmost) sits at
 * -M + j * 2M / (n - 1); photo 1 is the front card at +M, the others behind it in order. Pure and
 * deterministic (no random), so a redraw never moves a corner.
 */
export function stackSheets(count: number): StackSheet[] {
  const n = stackCardCount(count);
  if (n < 2) return [];
  const max = stackFanMaxAngle(count);
  const step = (2 * max) / (n - 1);
  const sheets: StackSheet[] = [];
  for (let depth = n - 1; depth >= 1; depth--) {
    const angle = Math.round((max - depth * step) * 1000) / 1000;
    sheets.push({ depth, angle, transform: stackFanTransform(angle) });
  }
  return sheets;
}

/** Height in rem of the strip of one folder tab peeking above the front media. */
const FOLDER_TAB_REM = 0.5;

/** How much narrower, per side and per depth, a folder tab is than the front media (percent of its width). */
const FOLDER_TAB_INSET_PERCENT = 4;

/** How far, in rem, and how turned, in degrees, each tab lifts on hover or press: the nearest tab least (owner, 2026-12-10). */
const FOLDER_TAB_LIFT = [
  { rem: 1, deg: -2 },
  { rem: 2.125, deg: 2 },
] as const;

/** At most this many tabs peek above the front media of a captioned stack. */
const FOLDER_TAB_MAX = 2;

/** One folder tab behind the front media of a captioned stack. */
/** Extra rise in rem a tilted tab's corner reaches beyond its straight lift. */
const FOLDER_TILT_ALLOWANCE_REM = 0.25;

interface StackFolderTab {
  /** 1 = just behind the front media; the deepest tab has the highest depth. */
  depth: number;
  /** Distance in rem from the top of the pile box to the top edge of this tab. */
  topRem: number;
  /** Inset in percent on each side: deeper tabs are narrower. */
  insetPercent: number;
  /** How far the tab rises, in rem, while the pile is hovered or pressed. */
  liftRem: number;
  /** The tilt of the tab while lifted, in degrees. */
  tiltDeg: number;
}

/** The folder pile of a captioned stack: its tabs (deepest first) and the height to reserve above the media. */
interface StackFolder {
  tabs: StackFolderTab[];
  /** Height in rem the pile reserves above the front media, so the layout is fixed before any byte lands. */
  reserveRem: number;
  /**
   * Height in rem of the hover zone above the pile: the deepest tab's lift plus the room its tilt
   * takes, so the pointer stays over the pile for the whole rise (no flicker at the top edge).
   */
  hoverZoneRem: number;
}

/**
 * The folder pile drawn for a stack whose bubble carries a caption (owner, 2026-12-10): up to
 * {@link FOLDER_TAB_MAX} straight tabs offset UPWARD behind the front media, each narrower than the
 * one in front, so only their top edge peeks. Pure and deterministic like {@link stackSheets}; the
 * reserved height is returned so the caller pads the box instead of measuring it.
 */
export function stackFolder(count: number): StackFolder {
  const back = Math.max(0, Math.min(count - 1, FOLDER_TAB_MAX));
  const tabs: StackFolderTab[] = [];
  for (let depth = back; depth >= 1; depth--) {
    tabs.push({
      depth,
      topRem: (back - depth) * FOLDER_TAB_REM,
      insetPercent: depth * FOLDER_TAB_INSET_PERCENT,
      liftRem: FOLDER_TAB_LIFT[depth - 1].rem,
      tiltDeg: FOLDER_TAB_LIFT[depth - 1].deg,
    });
  }
  const hoverZoneRem = tabs.reduce(
    (max, t) => Math.max(max, t.liftRem + FOLDER_TILT_ALLOWANCE_REM),
    0
  );
  return { tabs, reserveRem: back * FOLDER_TAB_REM, hoverZoneRem };
}

/**
 * The height, in px, a fan card is drawn at: the shape the message DECLARED, else the shape this
 * device MEASURED, else the tallest a card may be. An old message with neither is padded for the
 * worst case, so its card can never need more room than the box holds.
 */
export function stackCardHeight(
  declared: { width?: number; height?: number },
  measured: { width: number; height: number } | null
): number {
  const size = validMediaSize(declared.width, declared.height) ?? measured;
  if (!size) return STACK_CARD_MAX_HEIGHT;
  return Math.min(
    STACK_CARD_MAX_HEIGHT,
    STACK_CARD_WIDTH / normalizedAspectRatio(size.width, size.height)
  );
}

/**
 * The grid columns of the fan wrapper: the card keeps its fixed width in the middle and the side
 * room shrinks first (down to 0) when the bubble is narrower than the fan, so the card stays centred
 * and is never squeezed.
 */
export function stackFanColumns(x: number): string {
  return `minmax(0, ${x}px) ${STACK_CARD_WIDTH}px minmax(0, ${x}px)`;
}

/**
 * The room, in px, the fan needs around a card of `width` x `height` so the cards turned about their
 * bottom centre stay inside the wrapper's box at rest: nothing clipped, no overlap with the
 * neighbouring rows. Cards are widest at the max angle, so that one sets the box.
 */
export function stackFanPadding(
  width: number,
  height: number,
  count: number
): { x: number; top: number; bottom: number } {
  if (stackCardCount(count) < 2) return { x: 0, top: 0, bottom: 0 };
  const a = (stackFanMaxAngle(count) * Math.PI) / 180;
  const half = width / 2;
  const reachX = half * Math.cos(a) + height * Math.sin(a);
  const reachUp = height * Math.cos(a) + half * Math.sin(a);
  return {
    x: Math.max(0, Math.ceil(reachX - half)),
    top: Math.max(0, Math.ceil(reachUp - height)),
    bottom: Math.ceil(half * Math.sin(a)),
  };
}

/**
 * The reactions the stack shows: EVERY member's, merged pair by pair (last write wins), so a reaction
 * an older client put on any one photo stays visible under the stack. New reactions go to the lead.
 */
export function stackReactions(
  stack: MediaBatchStack,
  reactionsOf: (messageId: string) => MessageReaction[] | undefined
): MessageReaction[] {
  let merged: MessageReaction[] = [];
  for (const { message } of stack.members) {
    const next = mergeReactions(merged, reactionsOf(message.id) ?? []);
    if (next) merged = next;
  }
  return merged;
}

/**
 * Deletes a whole send: ONE deletion per member, in thread order, through the caller's ordinary
 * delete (`deleteOne`), so no photo is left to re-stack under a new lead. Neither the server nor MLS
 * has a batch deletion, so this is the one deterministic loop; every member is logged, and a member
 * whose deletion throws is logged and does not stop the others (a retry of the rest is the user's).
 *
 * Each member is AWAITED in order (the real delete is async: it sends an MLS message and writes the
 * tombstone, and the next member reads the conversation the previous one left), and an async
 * rejection is logged per member just like a throw.
 *
 * @returns the ids it tried, in order.
 */
export async function deleteStackMembers(
  stack: MediaBatchStack,
  deleteOne: (messageId: string) => void | Promise<void>
): Promise<string[]> {
  Log.d('mediaBatch', `delete stack ${stack.leadId.slice(0, 8)}: ${stack.members.length} members`);
  const tried: string[] = [];
  for (const { message } of stack.members) {
    tried.push(message.id);
    Log.d('mediaBatch', `delete stack member ${message.id.slice(0, 8)}`);
    try {
      await deleteOne(message.id);
    } catch (error) {
      Log.w('mediaBatch', `stack member ${message.id.slice(0, 8)} delete failed, going on`, error);
    }
  }
  return tried;
}
