import type { ChatMessage } from '$lib/types';
import { parseEnvelope } from '$lib/envelope';
import { isReelMessage } from '$lib/reels/chatReel';
import type { MediaRef } from '$lib/media';
import { isMediaBatch } from '$lib/mediaBatch';
import { isMessageGroupRow, type MessageGroup } from '$lib/utils/messageGrouping';
import type { SharedMediaItem } from '$lib/utils/chat/sharedContent';
import { Log } from '$lib/utils/Log';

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
    const key = media ? `${group.message.senderId}\u0000${media.batchId}` : '';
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
