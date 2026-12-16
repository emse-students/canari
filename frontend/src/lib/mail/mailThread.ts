/**
 * THE OPENED CONVERSATION, LAID OUT (owner, 2026-12-10, docs/wiki/mail-thread-layout.md).
 *
 * Chronological, top to bottom, like every mail app: the first message folded to one line, a
 * "N messages" block when two or more read ones sit between, the last message open at the bottom
 * (and every unread one), the view opening on the last. Pure: the thread draws what this returns.
 */
import { Log } from '$lib/utils/Log';
import type { MailMessage } from './mailTypes';

/**
 * Zimbra's fixed ids of Trash, Junk and Drafts: their messages are not part of a thread (a draft is
 * not in the conversation until it is sent).
 */
const EXCLUDED_FOLDERS = new Set(['3', '4', '6']);
/** Zimbra's fixed id of Sent: where the account's own answer lives. */
const SENT_FOLDER = '5';

/**
 * The messages the thread shows, oldest first: every folder but Trash, Junk and Drafts (so the account's own
 * answers in Sent are in), one copy per `Message-ID` (a mail the account sent to itself or copied
 * itself on lives in Sent AND the Inbox: the received copy is kept, it carries the unread state), and
 * the order stable for equal dates. Accepts any input order: a copy kept on the device is newest first.
 */
export function threadMessages(messages: readonly MailMessage[]): MailMessage[] {
  Log.d('MAIL-UI', `thread of ${messages.length} message(s)`);
  const byHeader = new Map<string, MailMessage>();
  const kept: MailMessage[] = [];
  for (const msg of messages) {
    if (EXCLUDED_FOLDERS.has(msg.folderId)) continue;
    const header = msg.messageIdHeader;
    if (header) {
      const twin = byHeader.get(header);
      if (twin) {
        Log.d('MAIL-UI', 'thread: a second copy of one Message-ID dropped');
        if (twin.folderId === SENT_FOLDER && msg.folderId !== SENT_FOLDER) {
          kept[kept.indexOf(twin)] = msg;
          byHeader.set(header, msg);
        }
        continue;
      }
      byHeader.set(header, msg);
    }
    kept.push(msg);
  }
  return kept
    .map((msg, index) => ({ msg, index }))
    .sort((a, b) => a.msg.date - b.msg.date || a.index - b.index)
    .map((entry) => entry.msg);
}

/** The ids open when a thread is drawn: the last message and every unread one (a lone one too). */
export function initiallyExpanded(
  messages: readonly { id: string; flags: { unread: boolean } }[]
): Set<string> {
  const open = new Set<string>();
  messages.forEach((msg, i) => {
    if (i === messages.length - 1 || msg.flags.unread) open.add(msg.id);
  });
  return open;
}

/** One block of the thread: a message (open or one folded line) or the folded middle run. */
export type ThreadItem =
  | { kind: 'message'; message: MailMessage; open: boolean }
  | { kind: 'gap'; count: number };

/**
 * The blocks to draw, oldest first. A run of two or more folded MIDDLE messages (neither the first
 * nor the last, not open) is one gap until `showMiddle`; a single one stays a line of its own.
 */
export function threadLayout(
  messages: readonly MailMessage[],
  open: ReadonlySet<string>,
  showMiddle: boolean
): ThreadItem[] {
  const items: ThreadItem[] = [];
  let run: MailMessage[] = [];
  const flush = () => {
    if (run.length >= 2 && !showMiddle) items.push({ kind: 'gap', count: run.length });
    else for (const message of run) items.push({ kind: 'message', message, open: false });
    run = [];
  };
  messages.forEach((message, i) => {
    const edge = i === 0 || i === messages.length - 1;
    if (!edge && !open.has(message.id)) {
      run.push(message);
      return;
    }
    flush();
    items.push({ kind: 'message', message, open: open.has(message.id) });
  });
  flush();
  return items;
}

/** The message the view opens on: the last one. */
export function scrollTargetId(messages: readonly MailMessage[]): string | null {
  return messages.at(-1)?.id ?? null;
}

/**
 * Whether a send that answers message `origin` belongs to the thread holding `messages`: the thread is
 * then read again once the server accepted the send. A new mail (`origin` null) joins no open thread.
 */
export function answersThread(messages: readonly MailMessage[], origin: string | null): boolean {
  return origin !== null && messages.some((msg) => msg.id === origin);
}
