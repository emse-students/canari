/**
 * FCM Message Cache - pre-injects messages into local storage.
 *
 * When the app is closed and an FCM notification arrives, CanariFirebaseMessagingService
 * decrypts the MLS message (to show the text in the notification) and writes an entry to
 * fcm_message_cache.ndjson. On app boot, consumeFcmCache() reads that file and injects the
 * messages into local storage BEFORE the full MLS sync (~10s) -> immediate display.
 *
 * Full messages coming from the MLS pipeline replace the FCM previews via
 * shouldUpgradeMessage() in useMessaging (merged when the JSON envelope arrives).
 *
 * **AND THE REPLACEMENT ONLY EVER GOES ONE WAY, WHICH UNTIL 2026-09-17 IT DID NOT.** The native
 * side writes a cache entry for EVERY frame it decrypts, with no foreground check - only the
 * notification itself is suppressed while the app is open. So a message received by a RUNNING app,
 * rendered from its real envelope and acknowledged to the server, still left an entry on disk; the
 * next boot drained it and `saveMessage` (a `put` on the primary key) wrote the notification's
 * caption straight over the envelope. Nothing could repair it afterwards, because an acknowledged
 * message is deleted from the server queue and is never delivered again - a photo became the words
 * "Photo", for good. The injection therefore asks what it would be replacing.
 *
 * **THE FILE IS DELETED ONLY AFTER THE INJECTION.** `take_fcm_cache` moves it aside and
 * `ack_fcm_cache` deletes it once the injection has run; until 2026-10-18 the read deleted it
 * first, so a process death before `saveMessage` lost the entries - and a notification quick reply's
 * entry is the only local record of a message this device sent. A take a dead process never
 * acknowledged is handed over again, which the never-downgrade rule above makes harmless.
 */

import { invoke } from '@tauri-apps/api/core';
import type { IStorage, StoredMessage } from '$lib/db';
import {
  deriveConversationIdentity,
  type ConversationIdentity,
} from '$lib/utils/chat/conversations';
import { appendLog } from '$lib/utils/sessionLog';
import { isEnvelopeContent } from '$lib/utils/chat/messageMerge';
import { mergeStoredMessage } from '$lib/db/messagePayload';
import { isTauriRuntime } from '$lib/utils/openExternal';
import { noteServerTime } from '$lib/utils/chat/serverClock';

/**
 * Shape of one entry in fcm_message_cache.ndjson (written by Android Kotlin and the
 * iOS Notification Service Extension). Both writers must produce the same fields so
 * the TypeScript consumer does not need to distinguish platforms.
 *
 * replyTo is written as the platform's native object (JSONObject on Android,
 * [String: Any] on iOS), so the JSON must match the TS-side reply-to contract.
 */
interface FcmCacheEntry {
  groupId: string;
  messageId: string;
  senderId: string;
  senderName: string;
  /**
   * The GROUP's display name, copied straight from the push - empty for a DM, and ALSO empty for a
   * group nobody named, which is why it is no longer asked to be the discriminator as well. That
   * job moved to {@link FcmCacheEntry.isGroup} on 2026-09-21.
   *
   * ABSENT, NOT EMPTY, ON A FILE WRITTEN BY AN OLDER NATIVE BUILD. The cache is a file on disk that
   * outlives an app update, so an entry queued before 2026-09-15 has no such key at all - see
   * {@link placeholderNameForPushEntry}, which is where that case is answered rather than here.
   */
  groupName?: string;
  /**
   * Whether the conversation is a GROUP, copied from the push's own `isGroup` field.
   *
   * **ONE FACT, WRITTEN ONCE, BY THE ONLY PARTY THAT HOLDS IT.** Until 2026-09-21 this was read off
   * `groupName` being non-empty, and production says a third of all groups (467 of 1433) carry no
   * name at all - 374 of them past MLS epoch 0, so established conversations rather than abandoned
   * rows. Every push from one of those was drawn here as a DM with its first sender as the peer.
   *
   * Absent means the push did not say: an entry written by a native build older than 2026-09-21,
   * or a message whose group row the server could not read (it logs and omits the key rather than
   * guessing). Absent is NOT `false`.
   */
  isGroup?: boolean;
  content: string;
  timestamp: number;
  /**
   * The SERVER's acceptance of the message in ms, the key the conversation is ordered on
   * (`messageTime`, owner 2026-10-31): the push's `createdAt` for an inbound row, the `receivedAt`
   * the quick reply's POST answered for our own. Absent from an entry written by an older native
   * build, or when the server's answer carried none - the row then keeps its `timestamp` until the
   * delivery pipeline brings the real frame.
   */
  serverTimestamp?: number;
  type: string;
  replyTo?: { id: string; senderId: string; preview: string } | null;
  /** `image | video | audio | file | reel` as the Rust push scanner read it; `reel` since WP-RC-7. */
  mediaKind?: string | null;
}

/**
 * The label a placeholder conversation row is given, from ONE push entry.
 *
 * **A SENDER'S NAME IS EVIDENCE ABOUT THE SENDER, NOT ABOUT THE CONVERSATION**, and until
 * 2026-09-15 this row took it as both. For a DM the two coincide, which is why it looked right; for
 * a GROUP it produced a row titled with whoever happened to message first. Measured on a two-person
 * group: the sidebar then held two rows carrying the same person's name, one the DM and one the
 * group, with nothing on either to tell them apart.
 *
 * **AND NOTHING EVER CORRECTED IT.** The docblock beside the write promised the Welcome would
 * overwrite the label - true for a group this device is JOINING, and vacuous for one it is already
 * in, which is every group a push can arrive for. A group's name is refreshed from the server by
 * exactly one seam, `ensureConversationForServerGroup`, and that seam now repairs a row it finds
 * already present instead of returning `existed` and leaving the label alone.
 *
 * The group id is the last resort, and it is deliberately NOT a name: `isRawId` recognises it and
 * `resolveConversationListPresentation` renders "Groupe" rather than a uuid. Saying nothing is the
 * honest answer when the push carried nothing.
 */
export function placeholderNameForPushEntry(
  entry: Pick<FcmCacheEntry, 'groupId' | 'senderName' | 'groupName'>
): string {
  return entry.groupName?.trim() || entry.senderName.trim() || entry.groupId;
}

/**
 * The IDENTITY a placeholder row is given, from ONE push entry - not just its label.
 *
 * **THE LABEL WAS NEVER THE WHOLE ANSWER, AND THE MISSING HALF WAS VISIBLE.** A row built from a
 * push carried a name and no type, and `buildConversationRow` writes `group` when a site does not
 * say - deliberately, because most sites that cannot say really are looking at a group. So the
 * first message from a NEW correspondent, the one case this whole file exists for, produced a
 * conversation typed `group`: drawn with `GroupAvatar` (a rounded square, and no user whose photo
 * to fetch) instead of the peer's round avatar, until a restart let the server sweep rewrite the
 * row. Reported by the user on 2026-09-18 as two separate defects - "no profile photo before
 * reloading the app" and "it is square instead of round for people" - which are this one.
 *
 * **THE DISCRIMINATOR WAS ALREADY ON THE WIRE, AND THIS FILE ALREADY DOCUMENTED IT.**
 * {@link FcmCacheEntry.groupName} is empty for a DM by the server's own contract, which is why it
 * does not travel beside an `isGroup` flag. Three states, not two:
 *
 * - **absent** - an entry written by a native build older than 2026-09-15. The push said nothing
 *   about the group, so neither does this: no type, and the builder's default stands. Learning
 *   nothing is the honest answer, and it is NOT the same as learning `group`.
 * - **present and non-empty** - a named group. The name is the label and the type is `group`.
 * - **present and empty** - a DM OR a group nobody named: typed only by `isGroup` below, and left
 *   UNTYPED without it (2026-12-03), labelled by its id.
 *
 * For a 1:1 (`isGroup === false`) the row is named with the canonical `self::peer` key rather than with the
 * sender's display name. That is what every other DM row on disk carries, and it is the only form
 * `deriveConversationIdentity` can read back: `ConversationMeta` has no type column, so a persisted
 * DM named "Firstname LASTNAME" comes back from storage as a group on the NEXT boot too. The label
 * a human sees is resolved from the peer id by `resolveConversationListPresentation`, as for every
 * other DM.
 *
 * **THE EDGE THIS USED TO GET WRONG IS NOW ANSWERED ON THE WIRE (2026-09-21).** Reading the three
 * states above off `groupName` alone could not separate a DM from a group NOBODY NAMED, and both
 * arrived as `''`; such a group was drawn as a DM with its first sender as the peer. Production
 * said that state is 467 of 1433 groups. {@link FcmCacheEntry.isGroup} now carries the answer from
 * the only party that holds it, and it is consulted FIRST. `groupName` is back to being a label.
 */
export function placeholderIdentityForPushEntry(
  entry: Pick<FcmCacheEntry, 'groupId' | 'senderId' | 'senderName' | 'groupName' | 'isGroup'>,
  userId: string
): PushPlaceholderIdentity {
  const named = entry.groupName?.trim();
  if (named) {
    return { conversationType: 'group', name: named, contactName: named };
  }

  // A GROUP THE PUSH NAMES NOT IS STILL A GROUP, and it must not be typed `direct`, which would give
  // it a peer it does not have. Its label is its ID, never the sender's name: an unnamed group, and
  // every named one once the server stops knowing group names (sealed names, step 3), would sit in
  // the list under one member's name - the 2026-09-08 defect - and a sender's name is no placeholder
  // the label repair can recognise. The id is (`isRawId`): the list draws it by its members' first
  // names until the members' own statement names it (the join push, or a frame).
  if (entry.isGroup === true) {
    return { conversationType: 'group', name: entry.groupId, contactName: entry.groupId };
  }

  const self = userId.trim().toLowerCase();
  const peer = entry.senderId.trim().toLowerCase();
  // ONLY `isGroup === false` says "1:1". An empty `groupName` with no `isGroup` is a build of
  // 2026-09-15..21, or a push whose group row the server could not read: it was read as a DM, and an
  // unnamed group stored that way stayed a 1:1 under its first sender's name for good (owner, iOS
  // `1.8.5`, 2026-12-03). Unknown stays unknown until the server answers (discovery, the boot repair).
  if (entry.isGroup === false && self && peer && peer !== self) {
    return {
      conversationType: 'direct',
      name: `${self}::${peer}`,
      contactName: peer,
      directPeerId: peer,
    };
  }

  // Nothing to go on: no type (see the docblock). An entry that carries an empty name is labelled by
  // its id, a placeholder the list recognises (`isRawId`), never by a sender who may be one member of
  // a group; the oldest entry, with no name field at all, keeps its label as before.
  const label = entry.groupName === undefined ? placeholderNameForPushEntry(entry) : entry.groupId;
  return { name: label, contactName: label };
}

/**
 * What {@link consumeFcmCache} wrote, for BOTH stores it has to leave consistent.
 *
 * The messages alone were not enough, and the gap was a user-visible P1: a first message from
 * someone you have no conversation with is decrypted by the FCM service, and this function writes
 * the message AND a placeholder conversation row for it - but the caller then merged only the
 * MESSAGES into the in-memory list, found no conversation to merge them into, and dropped them.
 * The app showed nothing until a restart re-read the placeholder from storage, which is exactly
 * what the user reported on 2026-09-08. **The placeholder is known HERE and nowhere else**, so it
 * is returned rather than re-derived: a `StoredMessage` carries no sender NAME, so a caller trying
 * to build the same row would have to invent one and the two stores would disagree on the label.
 */
export interface FcmCacheInjection {
  /** Messages written to the DB, so a caller can update in-memory state without a history reload. */
  messages: StoredMessage[];
  /** The placeholder conversation written for each group seen, keyed by group id. */
  placeholders: Map<string, PushPlaceholder>;
}

/**
 * What a push entry says about WHO a conversation is with.
 *
 * `displayName` is absent on purpose: {@link ConversationIdentity} carries both a `contactName` and
 * a `displayName`, and for a placeholder they are the same string - the row's `name`. Keeping one
 * field here is what stops the two stores drifting.
 */
export type PushPlaceholderIdentity = Omit<ConversationIdentity, 'displayName'> & { name: string };

/** One placeholder row, as both stores must see it. */
export type PushPlaceholder = PushPlaceholderIdentity & {
  updatedAt: number;
  /** The row is a NEUTRAL placeholder (`ConversationMeta.neutralPlaceholder`): persisted and drawn so. */
  neutralPlaceholder?: true;
};

/** One file the native side moved aside for a take: its name, and its size when read. */
interface TakenFile {
  name: string;
  bytes: number;
}

/** Nothing read, nothing written - the shape every early return owes. */
const NOTHING: FcmCacheInjection = { messages: [], placeholders: new Map() };

/** The take in flight, so a second caller runs after it rather than beside it. */
let inFlight: Promise<unknown> = Promise.resolve();

/**
 * Whether a push preview may replace the stored row `row`: only another preview. A full envelope
 * is richer than any caption, and a deletion is ABSORBING - its tombstone's content is plain text,
 * which the envelope test alone reads as a preview, so it is refused by its flag.
 */
function previewMayReplace(row: StoredMessage): boolean {
  return !row.isDeleted && !isEnvelopeContent(row.content);
}

/**
 * Reads the native FCM cache (Tauri only) and injects the messages into local storage.
 * Returns what was written - see {@link FcmCacheInjection} for why the placeholders travel too.
 * No-op on web/desktop (no native cache available).
 *
 * ONE TAKE AT A TIME. Two paths run it (the login pass, and the page's `flushFcmCache` - the return, the native
 * write signal and a catch-up's end, `fcmCacheSignal.ts`); serialized, a
 * taken file the native side still holds at the start of a take can only be one a dead process
 * never acknowledged, which is what the native side logs it as.
 *
 * `holdsGroup` says whether this device holds a group's MLS state (callers without an MLS service
 * pass `() => false` only when no group can be held).
 *
 * `mayWrite` is the caller's standing permission to put plaintext on this device: the account is
 * still signed in AND the server has confirmed the device. It is asked before the take, before
 * EACH write, and the acknowledgement follows only a take that ran to its end: a take that was
 * refused midway writes nothing more and deletes nothing, so the native files are handed over
 * again at the next take (the injection is idempotent) - and a wiped or revoked device is never
 * written to after its wipe.
 */
export function consumeFcmCache(
  deviceKeyB64: string,
  storage: IStorage,
  userId: string,
  mayWrite: () => boolean,
  holdsGroup: (groupId: string) => boolean
): Promise<FcmCacheInjection> {
  const run = inFlight.then(() =>
    consumeFcmCacheOnce(deviceKeyB64, storage, userId, mayWrite, holdsGroup)
  );
  // A failed take must not wedge every later one; its own caller still sees the rejection.
  inFlight = run.catch(() => undefined);
  return run;
}

/** One take, its injection and its acknowledgement - see {@link consumeFcmCache}. */
async function consumeFcmCacheOnce(
  deviceKeyB64: string,
  storage: IStorage,
  userId: string,
  mayWrite: () => boolean,
  holdsGroup: (groupId: string) => boolean
): Promise<FcmCacheInjection> {
  if (!isTauriRuntime()) return NOTHING;
  if (!mayWrite()) {
    appendLog(
      '[FCM_CACHE] take refused: the account or the device is not confirmed - nothing read'
    );
    return NOTHING;
  }

  // Declared without initializer: catch always returns, so it is definitely assigned before use.
  let take: { entries: FcmCacheEntry[]; files: TakenFile[] };
  try {
    take = await invoke<{ entries: FcmCacheEntry[]; files: TakenFile[] }>('take_fcm_cache');
  } catch (e) {
    appendLog(`[FCM_CACHE] Cache read failed: ${String(e)}`);
    return NOTHING;
  }
  const entries = take.entries;
  /**
   * Deletes what was taken - called once the injection has run, never before. What it closes is a
   * process death between the take and the writes; an entry whose write FAILED is logged and not
   * retried, as before, because replaying a take at every later one would re-inject everything else in it
   * each time (a message deleted since, a conversation left since).
   */
  const acknowledge = async (): Promise<void> => {
    if (take.files.length === 0) return;
    try {
      const deleted = await invoke<number>('ack_fcm_cache', { files: take.files });
      appendLog(`[FCM_CACHE] acknowledged: ${deleted}/${take.files.length} taken file(s) deleted`);
    } catch (e) {
      // The next boot hands the same entries over again, which the injection makes harmless.
      appendLog(`[FCM_CACHE] acknowledge failed, the next take replays it: ${String(e)}`);
    }
  };

  if (!entries.length) {
    await acknowledge();
    return NOTHING;
  }

  appendLog(`[FCM_CACHE] ${entries.length} message(s) to pre-inject from the FCM cache`);

  const injected: StoredMessage[] = [];
  let failed = 0;
  const placeholders = new Map<string, PushPlaceholder>();
  let refused = false;
  for (const entry of entries) {
    if (!mayWrite()) {
      refused = true;
      appendLog(
        '[FCM_CACHE] take stopped: the account signed out or the device was withdrawn - no further write, no acknowledgement'
      );
      break;
    }
    if (!entry.messageId || !entry.groupId || !entry.senderId) {
      appendLog(
        `[FCM_CACHE] Entry skipped (missing fields): ${JSON.stringify(entry).slice(0, 80)}`
      );
      continue;
    }
    // A SYSTEM EVENT IS A BANNER, NEVER A ROW. The native text for it is a bare predicate ("a ajoute
    // un membre au groupe") with no subject, and stored under the actor's id it drew as a message
    // THE ACTOR TYPED - a yellow own bubble when the actor was this user (reported 2026-10-14). The
    // MLS pipeline renders the real notice from the same frame, naming who did what through the
    // single name resolver, so the preview adds nothing but the wrong line.
    if (entry.type === 'system') {
      appendLog(
        `[FCM_CACHE] = id=${entry.messageId.slice(0, 8)} is a system event, banner only: the pipeline renders the notice`
      );
      continue;
    }
    // The push's `createdAt` (or a quick reply's `receivedAt`) is the SERVER's word: it bounds this
    // account's server read marks as a live frame does (serverClock.ts) - on a boot with no network
    // it may be the only statement there is.
    noteServerTime(userId, entry.serverTimestamp);
    const msg: StoredMessage = {
      id: entry.messageId,
      conversationId: entry.groupId,
      senderId: entry.senderId.toLowerCase(),
      content: entry.content,
      timestamp: entry.timestamp,
      ...(typeof entry.serverTimestamp === 'number' && entry.serverTimestamp > 0
        ? { serverTimestamp: entry.serverTimestamp }
        : {}),
      isFcmPreview: true,
    };
    try {
      // A PUSH PREVIEW MAY CREATE A ROW AND MAY REPLACE ANOTHER PREVIEW - NEVER AN ENVELOPE, AND
      // NEVER A TOMBSTONE: a deleted row's content is plain text, so the envelope test alone would
      // take it for a preview and write the deleted caption back over it (`previewMayReplace`).
      // `isEnvelopeContent` is the same predicate `shouldUpgradeMessage` uses to decide an upgrade
      // is worth making; asked here it decides the write is not. The row is left exactly as it is,
      // and it is NOT reported as injected: the in-memory merge that follows would otherwise be
      // handed a caption to draw over a message already on screen.
      // Read in the push's conversation, like every lookup by id: a row of another one is absent.
      const found = await storage.getMessagesByIds(entry.groupId, [entry.messageId], deviceKeyB64);
      if (found.unreadable.has(entry.messageId)) {
        appendLog(
          `[FCM_CACHE] = id=${entry.messageId.slice(0, 8)} stands as a row this device cannot open, preview dropped`
        );
        continue;
      }
      const existing = found.rows.get(entry.messageId);
      if (existing && !previewMayReplace(existing)) {
        appendLog(
          `[FCM_CACHE] = id=${entry.messageId.slice(0, 8)} already ${existing.isDeleted ? 'deleted' : 'a full envelope'}, preview dropped`
        );
        continue;
      }
      // The message has an FK to conversations(id). If the group was just joined in the
      // background, its conversation row does not exist yet -> saveMessage fails
      // (SQLITE_CONSTRAINT_FOREIGNKEY, code 787) and the preview is lost. So first insert a
      // non-destructive placeholder (INSERT OR IGNORE); lifecycle 'pending' because the group is
      // not synced yet.
      //
      // THE LABEL IS NOT TRANSIENT, WHICH IS WHY IT IS NO LONGER A GUESS. This comment used to say
      // the sender's name served as a transient label that the Welcome would overwrite - and for a
      // group this device is already a member of no Welcome is ever coming, so the guess was the
      // name for good. {@link placeholderNameForPushEntry} carries what the push actually knew.
      // A ROW ALREADY STORED SPEAKS FIRST (round 9): `mergeConversation` below never overwrites it, so
      // memory must follow what is stored, not what this push would have written - a neutral row
      // stored while the held list was unknown stays neutral in memory when the list is known later.
      const stored = await storage.getConversation(entry.groupId).catch((e: unknown) => {
        appendLog(
          `[FCM_CACHE] stored row of ${entry.groupId.slice(0, 8)}... unreadable, the push's own placeholder is used: ${String(e)}`
        );
        return null;
      });
      const storedIdentity = stored
        ? deriveConversationIdentity(stored.name, userId, entry.groupId)
        : null;
      const pushIdentity: PushPlaceholderIdentity =
        stored && storedIdentity
          ? {
              conversationType: storedIdentity.conversationType,
              contactName: storedIdentity.contactName,
              ...(storedIdentity.directPeerId ? { directPeerId: storedIdentity.directPeerId } : {}),
              name: stored.name,
            }
          : placeholderIdentityForPushEntry(entry, userId);
      // A HELD GROUP IS NOT PERSISTED AS A DM FROM THE PUSH'S FLAG (round 7): memory draws it neutral
      // (`fcmMemoryMerge`), so storage carries the same neutral placeholder and a restart shows what
      // memory showed; the tree decides later (`directTree.ts`).
      const neutral = pushIdentity.conversationType === 'direct' && holdsGroup(entry.groupId);
      if (neutral) {
        appendLog(
          `[FCM_CACHE] ${entry.groupId.slice(0, 8)}... is held here: its placeholder is neutral, not a DM from the push flag`
        );
      }
      // THE DURABLE MARKER travels with the neutral placeholder, in both stores: a stored row keeps the
      // one it has, a new row gets it only when it is neutral (type unknown, labelled by its id).
      const marked = stored
        ? stored.neutralPlaceholder === true
        : neutral ||
          (pushIdentity.conversationType === undefined && pushIdentity.name === entry.groupId);
      const placeholder: PushPlaceholder = {
        ...(neutral ? { name: entry.groupId, contactName: entry.groupId } : pushIdentity),
        updatedAt: entry.timestamp,
        ...(marked ? { neutralPlaceholder: true as const } : {}),
      };
      // ONLY `name` REACHES STORAGE, AND THAT IS NOT A LOSS - `ConversationMeta` has no type and no
      // peer column, so the name IS the persisted identity and `deriveConversationIdentity` reads it
      // back. The rest of the identity travels in memory, to the caller, for the row it builds now.
      if (!mayWrite()) {
        refused = true;
        appendLog('[FCM_CACHE] take stopped before a write: the device was withdrawn');
        break;
      }
      await storage.mergeConversation({
        id: entry.groupId,
        lifecycle: 'pending',
        name: placeholder.name,
        updatedAt: placeholder.updatedAt,
        ...(placeholder.neutralPlaceholder ? { neutralPlaceholder: true as const } : {}),
      });
      // RECORDED ONLY ON THE PATH THAT WROTE IT, so the caller cannot be handed a label for a row
      // that does not exist: a throw below leaves neither store carrying this group.
      placeholders.set(entry.groupId, placeholder);
      // A preview replaces a preview by COMPARE-AND-SET, re-asking at the write whether the row is
      // still one - a body the drain stored meanwhile is never written over, and a reaction merged
      // onto the old preview stays. A new row is written only where none stands.
      const written = existing
        ? await storage.mergeMessages(
            entry.groupId,
            [msg.id],
            (current) => (previewMayReplace(current) ? mergeStoredMessage(current, msg) : null),
            deviceKeyB64
          )
        : await storage.saveMessagesIfAbsent([msg], deviceKeyB64);
      if (!written.has(msg.id)) {
        appendLog(
          `[FCM_CACHE] = id=${entry.messageId.slice(0, 8)} was written by another writer meanwhile, preview dropped`
        );
        continue;
      }
      injected.push(msg);
      appendLog(
        `[FCM_CACHE] ✓ id=${entry.messageId.slice(0, 8)} group=${entry.groupId.slice(0, 8)} type=${entry.type}`
      );
    } catch (e) {
      failed++;
      appendLog(`[FCM_CACHE] Injection failed id=${entry.messageId.slice(0, 8)}: ${String(e)}`);
    }
  }

  appendLog(`[FCM_CACHE] Injection done: ${injected.length}/${entries.length} message(s) injected`);
  if (failed > 0) {
    appendLog(
      `[FCM_CACHE] ${failed} write(s) FAILED - those previews are lost, see the lines above`
    );
  }
  if (!refused) await acknowledge();
  return { messages: injected, placeholders };
}
