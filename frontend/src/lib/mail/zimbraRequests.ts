import { MailError } from './mailErrors';
import { Log } from '$lib/utils/Log';
import { OWN_DRAFT } from './mailTypes';
import type { MailActionOp, MailAddress, OutgoingMessage } from './mailTypes';

/**
 * THE ZIMBRA SOAP REQUESTS THIS CLIENT SENDS, AS PURE BUILDERS (docs/wiki/mail-client-transport.md).
 *
 * Each returns the `Body` of one call (`{ SearchRequest: {...} }`), handed to
 * `ZimbraSoapClient.call` by `MailSession`. Pure and silent, so each shape is asserted by a test
 * without a connection; the shapes are the ones measured on partage.emse.fr (Zimbra 9.0.0_ZEXTRAS).
 */

type Body = Record<string, unknown>;

const MAIL = 'urn:zimbraMail';
const ACCOUNT = 'urn:zimbraAccount';

/** `AuthRequest`: the address and the password, answered with a session token. */
export function authRequest(address: string, password: string): Body {
  return {
    AuthRequest: {
      _jsns: ACCOUNT,
      account: { by: 'name', _content: address },
      password: { _content: password },
    },
  };
}

/** `EndSessionRequest`: ends the session on the server (the token stops working). */
export function endSessionRequest(): Body {
  return { EndSessionRequest: { _jsns: ACCOUNT, logoff: '1' } };
}

/** `GetInfoRequest`: the account's canonical name and its attributes (display name). */
export function getInfoRequest(): Body {
  return { GetInfoRequest: { _jsns: ACCOUNT, sections: 'mbox,attrs' } };
}

/** `GetFolderRequest`: the whole folder tree, with counts. */
export function getFolderRequest(): Body {
  return { GetFolderRequest: { _jsns: MAIL } };
}

/** The id of the mailbox root, the parent of every top-level folder (Zimbra's fixed `1`). */
export const ROOT_FOLDER_ID = '1';

/**
 * `CreateFolderRequest`: a mail folder `name` under `parentId` (the root by default), in the mail
 * (`message`) view the system folders carry. `fie: 1` ("fetch if exists") answers with the folder already
 * there instead of a `mail.ALREADY_EXISTS` fault, so a second device that created it first, or a
 * press repeated, lands on the same folder.
 */
export function createFolderRequest(name: string, parentId: string = ROOT_FOLDER_ID): Body {
  return {
    CreateFolderRequest: {
      _jsns: MAIL,
      folder: { name, l: parentId, view: 'message', fie: 1 },
    },
  };
}

/** What a list asks for. */
export interface SearchOptions {
  /** The folder listed; `null` searches the whole mailbox. */
  folderId: string | null;
  /** The reader's search, in Zimbra's query syntax; empty lists the folder. */
  query: string;
  offset: number;
  limit: number;
  /**
   * The order: newest first by date (the default, what the screens list), or by item id, newest
   * first (`idDesc`, measured on Partage 2026-11-27) - the order the new-mail watcher reads, because
   * Zimbra hands ids out in increasing order, so a page in that order is ITS proof of where to stop.
   */
  sortBy?: 'dateDesc' | 'idDesc';
  /**
   * Pages AFTER this item, in the order above (Zimbra's `cursor`), instead of by `offset`: the
   * new-mail watcher reads by id from the last id it saw, so a mail arriving or leaving mid-read never
   * shifts a page (measured on Partage 2026-11-28: the page after the cursor starts right below it,
   * never overlaps the one before).
   */
  after?: string;
}

/**
 * The Zimbra query for `options`: the folder by ID (`inid:`, never by name - the system folders'
 * names are localised on the server), AND the reader's own query in parentheses, so its `or` cannot
 * escape the folder.
 */
export function searchQuery(options: Pick<SearchOptions, 'folderId' | 'query'>): string {
  const parts: string[] = [];
  if (options.folderId !== null) parts.push(`inid:${quoteSearchValue(options.folderId)}`);
  const own = options.query.trim();
  if (own) {
    if (!parenthesesBalanced(own)) throw new MailError('invalid_query', 'unbalanced-parentheses');
    parts.push(`(${own})`);
  }
  return parts.length ? parts.join(' ') : 'is:anywhere';
}

/**
 * A value quoted for Zimbra's query language (`subject:${quoteSearchValue(text)}`): in double quotes,
 * the backslash and the quote escaped, so a value can never close its quotes and add a term.
 */
export function quoteSearchValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Whether `query`'s parentheses balance outside quoted values. An unbalanced `)` would close the
 * parentheses {@link searchQuery} puts around the reader's query and let it escape the folder.
 */
export function parenthesesBalanced(query: string): boolean {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < query.length; i++) {
    const c = query[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return false;
  }
  return depth === 0 && !quoted;
}

/** `SearchRequest` for a page of conversations or of messages, newest first. */
export function searchRequest(types: 'conversation' | 'message', options: SearchOptions): Body {
  return {
    SearchRequest: {
      _jsns: MAIL,
      query: searchQuery(options),
      types,
      sortBy: options.sortBy ?? 'dateDesc',
      offset: options.offset,
      limit: options.limit,
      ...(options.after !== undefined
        ? { cursor: { id: options.after, sortVal: options.after } }
        : {}),
    },
  };
}

/**
 * The ONE search that rechecks the mail notices shown: which of exactly `ids` are still in the inbox
 * (`inid:"2"`), each with its flags, so the caller reads which are still unread. The same query as
 * Android's native watch (`mailShownCheckRequest`, `MailShown.kt`); the limit is the list's size, so
 * one page holds every answer.
 */
export function shownCheckRequest(ids: readonly number[]): Body {
  if (ids.length === 0) throw new MailError('internal', 'empty-shown-check');
  return {
    SearchRequest: {
      _jsns: MAIL,
      query: `inid:"2" item:{${ids.join(',')}}`,
      types: 'message',
      offset: 0,
      limit: ids.length,
    },
  };
}

/**
 * The headers a read asks Zimbra to return beside the message: `In-Reply-To` names the message a
 * reaction reacts to; `X-MS-Reactions` and `List-Id` decide whether a reaction may be SENT to a message
 * (docs/wiki/mail-reactions.md). Zimbra does not return them by default.
 */
const REQUESTED_HEADERS = [
  { n: 'In-Reply-To' },
  { n: 'References' },
  { n: 'X-MS-Reactions' },
  { n: 'List-Id' },
  { n: 'Precedence' },
  { n: 'List-Unsubscribe' },
  { n: 'List-Post' },
  { n: 'Auto-Submitted' },
];

/** `GetConvRequest`: every message of a conversation, with its HTML body (defanged). */
export function getConvRequest(id: string): Body {
  return {
    GetConvRequest: { _jsns: MAIL, c: { id, fetch: 'all', html: 1, header: REQUESTED_HEADERS } },
  };
}

/** `GetConvRequest` without bodies: only the conversation's messages and the folder each is in. */
export function getConvMessagesRequest(id: string): Body {
  return { GetConvRequest: { _jsns: MAIL, c: { id } } };
}

/** `GetMsgRequest`: one message, with its HTML body (defanged by Zimbra). */
export function getMsgRequest(id: string): Body {
  return { GetMsgRequest: { _jsns: MAIL, m: { id, html: 1, header: REQUESTED_HEADERS } } };
}

/** Zimbra's `op` for each action. */
const ACTION_OPS: Record<MailActionOp, string> = {
  read: 'read',
  unread: '!read',
  flag: 'flag',
  unflag: '!flag',
  move: 'move',
  trash: 'trash',
  spam: 'spam',
  not_spam: '!spam',
  delete: 'delete',
};

/** Which items an action targets: messages (`MsgAction`) or whole conversations (`ConvAction`). */
export type ActionTarget = 'message' | 'conversation';

/** The letters Zimbra's `tcon` uses for the folders a conversation action may leave alone. */
const TCON_LETTERS: Partial<Record<string, string>> = {
  trash: 't',
  junk: 'j',
  sent: 's',
  drafts: 'd',
};

/**
 * The target constraint of a conversation action listed from `role`'s folder: every message of the
 * conversation EXCEPT those in Trash, Junk, Sent and Drafts - unless that is the folder listed. So
 * trashing a conversation from the inbox leaves the account's own sent replies where they are, and
 * moving one out of the trash does not pull its sent copies along - the webmail's own rule.
 */
export function conversationConstraint(role: string | null): string {
  const letters = Object.entries(TCON_LETTERS)
    .filter(([folder]) => folder !== role)
    .map(([, letter]) => letter)
    .join('');
  return `-${letters}`;
}

/**
 * The folder roles whose messages a conversation action listed from `role`'s folder leaves alone:
 * the SAME set as {@link conversationConstraint}, as roles, so a client can name the messages the
 * action will take (an undo moves exactly those back, by message id).
 */
export function conversationExcludedRoles(role: string | null): string[] {
  return Object.keys(TCON_LETTERS).filter((folder) => folder !== role);
}

/**
 * `MsgActionRequest` or `ConvActionRequest` applying `op` to every id at once (bulk), with the
 * destination folder for `move` and `not_spam`, and the target constraint for a conversation.
 */
export function actionRequest(
  target: ActionTarget,
  op: MailActionOp,
  ids: readonly string[],
  extra: { folderId?: string; constraint?: string } = {}
): Body {
  const action: Record<string, unknown> = { op: ACTION_OPS[op], id: ids.join(',') };
  if (extra.folderId !== undefined) action.l = extra.folderId;
  if (target === 'conversation' && extra.constraint) action.tcon = extra.constraint;
  return target === 'message'
    ? { MsgActionRequest: { _jsns: MAIL, action } }
    : { ConvActionRequest: { _jsns: MAIL, action } };
}

/** One address as Zimbra's `e` element (`t`: t to, c cc, b bcc). */
function addressElement(type: 't' | 'c' | 'b', address: MailAddress): Record<string, string> {
  return address.name
    ? { t: type, a: address.address, p: address.name }
    : { t: type, a: address.address };
}

/**
 * The parts a message carries by reference, with the draft's own named by its CURRENT id
 * ({@link OWN_DRAFT}). A part of the draft with no draft id to name cannot be fetched: it is dropped,
 * and said, never sent with a wrong id.
 */
export function ownDraftParts(message: OutgoingMessage): OutgoingMessage['forwardedParts'] {
  return message.forwardedParts.flatMap((p) => {
    if (p.messageId !== OWN_DRAFT) return [p];
    if (message.draftId) return [{ ...p, messageId: message.draftId }];
    Log.w('MAIL-REQ', 'a part of the draft itself has no draft id to name - dropped');
    return [];
  });
}

/** The `m` element shared by `SendMsg` and `SaveDraft`. */
function messageElement(message: OutgoingMessage): Record<string, unknown> {
  const m: Record<string, unknown> = {
    e: [
      ...message.to.map((a) => addressElement('t', a)),
      ...message.cc.map((a) => addressElement('c', a)),
      ...message.bcc.map((a) => addressElement('b', a)),
    ],
    su: { _content: message.subject },
    mp: [
      message.html === null
        ? { ct: 'text/plain', content: { _content: message.text } }
        : {
            ct: 'multipart/alternative',
            mp: [
              { ct: 'text/plain', content: { _content: message.text } },
              { ct: 'text/html', content: { _content: message.html } },
            ],
          },
    ],
  };
  if (message.attachments.length || message.forwardedParts.length) {
    const attach: Record<string, unknown> = {};
    if (message.attachments.length) {
      attach.aid = message.attachments.map((a) => a.uploadId).join(',');
    }
    const held = ownDraftParts(message);
    if (held.length) attach.mp = held.map((p) => ({ mid: p.messageId, part: p.part }));
    m.attach = attach;
  }
  if (message.origin) {
    m.origid = message.origin.messageId;
    m.rt = message.origin.kind === 'reply' ? 'r' : 'w';
    if (message.origin.messageIdHeader) m.irt = { _content: message.origin.messageIdHeader };
  }
  return m;
}

/** `SendMsgRequest`: sends `message`, and deletes the draft it was saved as (`did`). */
export function sendMsgRequest(message: OutgoingMessage): Body {
  const m = messageElement(message);
  if (message.draftId) m.did = message.draftId;
  return { SendMsgRequest: { _jsns: MAIL, suid: message.suid, m } };
}

/**
 * `SendMsgRequest` of a message uploaded whole (`aid`: its RFC 822 text, put through the upload
 * servlet), the one way to send a part with `Content-Disposition: reaction`: the SOAP `mp` element
 * carries `ct` and `content` only (zm-mailbox ParseMimeMessage), so a reaction is raw MIME.
 */
export function sendRawMsgRequest(message: OutgoingMessage, uploadId: string): Body {
  const m: Record<string, unknown> = { aid: uploadId };
  if (message.origin) {
    m.origid = message.origin.messageId;
    m.rt = 'r';
  }
  return { SendMsgRequest: { _jsns: MAIL, suid: message.suid, m } };
}

/** `SaveDraftRequest`: saves `message` as a draft, over the draft it already is (`id`). */
export function saveDraftRequest(message: OutgoingMessage): Body {
  const m = messageElement(message);
  if (message.draftId) m.id = message.draftId;
  return { SaveDraftRequest: { _jsns: MAIL, m } };
}

/** `AutoCompleteRequest`: addresses matching `name`, the school directory (GAL) included. */
export function autoCompleteRequest(name: string): Body {
  return { AutoCompleteRequest: { _jsns: MAIL, name, includeGal: 1 } };
}

/**
 * `CreateWaitSetRequest` (lot 4, the new-mail watcher): a server-held wait over THIS account's
 * messages (`defTypes: "m"`), named by its address. Measured on Partage 2026-11-27: the SOAP session
 * `NoOpRequest wait=1` needs is never created there, so a wait set is the one blocking wait it
 * offers. Answered with the wait set's id and the sequence to wait from.
 */
export function createWaitSetRequest(address: string): Body {
  return { CreateWaitSetRequest: { _jsns: MAIL, defTypes: 'm', add: { a: [{ name: address }] } } };
}

/**
 * `WaitSetRequest`: blocks on the server until the account's messages change after `seq`, or
 * `timeoutSeconds` pass with no change (Partage answers no sooner than about 30 s, measured).
 */
export function waitSetRequest(waitSet: string, seq: string, timeoutSeconds: number): Body {
  return {
    WaitSetRequest: { _jsns: MAIL, waitSet, seq, block: 1, timeout: timeoutSeconds },
  };
}

/** `DestroyWaitSetRequest`: releases the wait set on the server (it also lapses by itself). */
export function destroyWaitSetRequest(waitSet: string): Body {
  return { DestroyWaitSetRequest: { _jsns: MAIL, waitSet } };
}

/**
 * `FolderActionRequest` marking every item of `folderId` read, in ONE request (`op=read` on a
 * folder is the server's own "mark all read": never one request per message).
 */
export function folderReadRequest(folderId: string): Body {
  return { FolderActionRequest: { _jsns: MAIL, action: { op: 'read', id: folderId } } };
}

/**
 * `FolderActionRequest` deleting every item of `folderId` for good, in ONE request (`op=empty`; with
 * `recursive` its subfolders go too, as the webmail's "Empty Trash" does). Only Trash and Junk are
 * ever asked (`canEmpty`).
 */
export function folderEmptyRequest(folderId: string): Body {
  return {
    FolderActionRequest: { _jsns: MAIL, action: { op: 'empty', id: folderId, recursive: true } },
  };
}
