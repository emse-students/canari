/**
 * THE DURABLE HALF OF THE BACKGROUND PUBLISH QUEUE (owner, 2026-11-06): a post the member pressed
 * "Publier" on lives HERE until the server holds it, so a reload, a kill or a phone that suspended
 * the app never loses it - `docs/wiki/frontend/modules/posts.md#the-background-publish-queue`.
 *
 * ONE DATABASE PER ACCOUNT, `CanariDBPublish_<userId>`. Its own database rather than a store of the
 * message store's (`CanariDB_<userId>` does not exist on a phone, whose messages are SQLite), and
 * the `CanariDB` prefix is what the device wipe enumerates, so a reset removes it with the rest. The
 * connection CLOSES ITSELF on `versionchange`, which is the event a `deleteDatabase` raises: the
 * wipe's delete never blocks on it, with no close step the wipe has to remember.
 *
 * NOT SEALED BY THE DEVICE KEY, deliberately: it holds what the composer draft already holds in the
 * clear (`postComposerDraft.ts`, localStorage) plus the media the member chose, and the CEK of an
 * upload in progress - which the post row on the server carries anyway (a post's media key is not
 * end-to-end). So it is not a `SealedStore` and a PIN change has nothing to re-seal here.
 *
 * TWO STORES, WRITTEN TOGETHER. `posts` holds one small record per queued post (the payload and each
 * media's progress: prepared, the resumable session, the uploaded ref); `files` holds the bytes, one
 * record per media, keyed `<postId>/<index>`. A record and its bytes change in ONE transaction, so
 * the original file and the prepared one are never both - or neither - what the record names.
 */
import type { CreatePostPayload, PostFeed, PostMediaRef, UpdatePostPayload } from '$lib/posts/api';
import type { OutboxResumableUpload } from '$lib/db/types';
import type { MediaLoudness } from '$lib/video/loudnessMeter';
import { idbCommitted, idbRequest } from '$lib/db/outboxBlob';
import { IdbConnection } from '$lib/db/idbConnection';
import { appendLog } from '$lib/utils/sessionLog';

const DB_PREFIX = 'CanariDBPublish_';

/** The queue's database for `userId` - also what the account wipe deletes (`accountIndexedDbNames`). */
export function publishQueueDbName(userId: string): string {
  return DB_PREFIX + userId;
}
const DB_VERSION = 1;
const POSTS = 'posts';
const FILES = 'files';

/** One media of a queued post, in the post's order. */
export interface QueuedMedia {
  /** The name, type and size of the file the member CHOSE (shown while it is prepared). */
  name: string;
  type: string;
  size: number;
  caption?: string;
  /**
   * Set once the file was prepared (a photo compressed, a video re-encoded): the bytes in `files`
   * are then the PREPARED ones, and they are never prepared again - an encoder is not bit-exact, and
   * the resumable session is bound to the bytes it was opened for.
   */
  prepared?: {
    name: string;
    type: string;
    size: number;
    width?: number;
    height?: number;
    /** A video's prepared length in whole ms: with the frame, what makes the post a CanaReel. */
    durationMs?: number;
    /**
     * A video's first frame as a ThumbHash (`MediaRef.placeholder`), made from the PREPARED file:
     * what a reader's feed draws before a byte of the video arrives (owner, 2026-11-10).
     */
    placeholder?: string;
    /** A video's measured sound (`MediaRef.loudness`), measured with its preparation. */
    loudness?: MediaLoudness;
  };
  /**
   * A take of the CanaReels camera (`queueReelPublish`): prepared as the camera's publish step
   * always prepared it - capped at the reel's longest length, trimmed to its picture, its sound
   * removed when the member removed it, under the encoder lease the chat take shares. Absent: an
   * ordinary post media, prepared as the composer prepares it.
   */
  take?: QueuedTakePreparation;
  /**
   * The class the blob is uploaded under, decided ONCE before its session opens and kept with it:
   * `archive` (absent) for a post's media, `reel-pending` for a reel whose file conversations adopt
   * (reels-in-chat 15.5) - the only class a chat hold may be put on.
   */
  uploadClass?: QueuedUploadClass;
  /** The resumable session of this media's upload, written before its first part leaves. */
  upload?: OutboxResumableUpload;
  /** Set once the server holds the blob: the ref the post carries. Never uploaded again. */
  ref?: PostMediaRef;
}

/** How the camera's take is prepared, recorded with it so a resume prepares it the same way. */
export interface QueuedTakePreparation {
  /** The cap the take is prepared under, in ms (`longestReelMs` of the served rule). */
  maxDurationMs: number;
  /** The member removed the sound: the published file carries no audio track. */
  removeAudio?: true;
}

/** The upload classes the queue uses; absent on a record means `archive`. */
export type QueuedUploadClass = 'archive' | 'reel-pending';

/** Why a queued post stopped for good until the member acts: a sentence and the stage it stopped at. */
export interface QueuedPostFailure {
  stage: 'moderation' | 'mediaPrepare' | 'mediaUpload' | 'createPost' | 'withdraw';
  /** The sentence shown, in the member's language at the time it failed. */
  message: string;
  /**
   * A refusal a Retry cannot cure (`retryCannotCure`): the queued payload is fixed, so it would be
   * refused again, word for word. Only Delete is offered - never an endless Retry.
   */
  final?: true;
}

/**
 * What a queued record WRITES. A new post (`kind` absent, every record before the other two existed)
 * is created under its own id; an EDIT of a published post that adds media, and a COMMENT carrying a
 * picture, are the other two writes the member would otherwise wait on while their files go up
 * (owner, 2026-11-06, item 2 of the weak-network entry). They share the pass, the durable state, the
 * member's Pause, Retry and Delete, and differ only in the request that ends them and in how a
 * Delete takes them back (`queuedWrite.ts`).
 */
interface QueuedBase {
  /**
   * The record's id, minted at the press. A post's is the post's own id (the server stores the post
   * under it, `post-client-id.ts`); a comment's is the comment's (`comment-client-id.ts`); an
   * edit's is its own, an edit having no id of the server's to carry.
   */
  id: string;
  /** Orders the queue: the writes go in the order they were pressed. */
  queuedAt: number;
  media: QueuedMedia[];
  /** The feed a new post lands in (`landingFeedFor`); `null` for an edit and a comment. */
  landing: PostFeed | null;
  /** Set when the write stopped for good; cleared by a retry. Absent: the queue works on it. */
  failure?: QueuedPostFailure;
  /** The member paused it: kept, not worked on until "Reprendre". */
  paused?: true;
  /**
   * Written BEFORE the first request that ends the write leaves: from then on it may have landed,
   * so a Delete must take it back on the server rather than only forget it here.
   */
  createSent?: true;
  /** The member deleted it: the queue takes it back everywhere, then forgets it (`withdraw`). */
  withdrawn?: true;
  /**
   * The chat take of the same press (reels-in-chat 15.5, D-onefile): it waits for THIS post's
   * upload and adopts it. Set by the CanaReels camera when the take was also sent to conversations.
   */
  chatTakeId?: string;
  /**
   * Written once the chat take was told how it ends - adopted this post's file, or told to upload
   * its own - so a resumed pass never tells it twice.
   */
  takeHandedOver?: true;
}

/** A new post waiting to be published. */
interface QueuedNewPost extends QueuedBase {
  kind?: undefined;
  /** Everything the post carries but its media. */
  payload: Omit<CreatePostPayload, 'media' | 'images'>;
}

/**
 * An edit of a published post that adds media: the files go up first, then ONE `PATCH` carries the
 * whole edit with the media the post already held (`keep`, in order) followed by the new ones. The
 * record's id is the edit's id (`UpdatePostPayload.editId`): the server claims it, so a resend is
 * answered from the post and a Delete learns whether the edit landed.
 */
interface QueuedEdit extends QueuedBase {
  kind: 'edit';
  /** The post being edited. */
  postId: string;
  /** The refs the post held when the edit was pressed, kept before the new media. */
  keep: PostMediaRef[];
  /** What the edit was written from (the text and media ids): a post no longer that refuses it. */
  base?: { markdown: string; mediaIds: string[] };
  payload: Omit<UpdatePostPayload, 'media' | 'images'>;
}

/** What a queued comment says besides its picture. */
export interface QueuedCommentPayload {
  text: string;
  parentId?: string;
  /** The reply answered when it is not the thread root. */
  replyToId?: string;
  /** Who it is written as (`commentIdentityFields`): absent, the member's own name. */
  associationId?: string;
  anonymous?: boolean;
}

/** A comment carrying one picture, sent under its own client id once the picture is up. */
interface QueuedComment extends QueuedBase {
  kind: 'comment';
  /** The post commented on. */
  postId: string;
  payload: QueuedCommentPayload;
}

/** One write waiting to be sent: a post, an edit or a comment. */
export type QueuedPost = QueuedNewPost | QueuedEdit | QueuedComment;

/**
 * What the MEMBER sets on a queued post (Delete, Pause, Resume, Retry), written by
 * {@link PublishQueueStore.mark} alone. The runner's writes never carry them: a runner's copy is read
 * before the member acted, and writing it whole would erase a Delete or a Pause another tab - or this
 * one - set meanwhile (review of #3061: a Delete during an upload's `persist` was lost and the post
 * published).
 */
export interface MemberMarks {
  withdrawn?: true;
  paused?: boolean;
  /** Retry, Resume, Delete: the stopped post's failure goes. */
  clearFailure?: true;
}

/**
 * The record a RUNNER's write leaves: its copy, with the member's marks taken from the STORED record
 * - set once, they stay set until {@link markedPost} clears them. The runner's copy learns them too,
 * so the step that wrote it sees a Delete or a Pause at once.
 */
export function runnerWrite(stored: QueuedPost, incoming: QueuedPost): QueuedPost {
  delete incoming.withdrawn;
  delete incoming.paused;
  if (stored.withdrawn) incoming.withdrawn = true;
  if (stored.paused) incoming.paused = true;
  // A refusal of the SEND that lands as the member deletes the post must not stop the Delete: the
  // pass leaves out a post with a failure, so it would never be taken back. Only a refused
  // withdrawal is a withdrawn post's failure.
  if (stored.withdrawn && incoming.failure && incoming.failure.stage !== 'withdraw') {
    delete incoming.failure;
  }
  return incoming;
}

/** The record the member's `marks` leave on `stored`. */
export function markedPost(stored: QueuedPost, marks: MemberMarks): QueuedPost {
  const next: QueuedPost = { ...stored };
  if (marks.withdrawn) next.withdrawn = true;
  if (marks.paused === true) next.paused = true;
  if (marks.paused === false) delete next.paused;
  if (marks.clearFailure) delete next.failure;
  return next;
}

/** The bytes of one media. */
export interface QueuedFile {
  bytes: ArrayBuffer;
  name: string;
  type: string;
}

/** A record the store holds that names bytes it does not hold: a typed, visible failure. */
export class QueuedFileMissingError extends Error {
  constructor(postId: string, index: number) {
    super(`the media ${index} of queued post ${postId} is no longer stored on this device`);
    this.name = 'QueuedFileMissingError';
  }
}

const fileKey = (postId: string, index: number) => `${postId}/${index}`;

/** The queue's durable store for one account. */
export class PublishQueueStore {
  /** The connection to the account's queue database, reopened when the system closes it. */
  private readonly connection: IdbConnection;

  constructor(readonly userId: string) {
    this.connection = new IdbConnection({
      name: publishQueueDbName(userId),
      version: DB_VERSION,
      upgrade: (db) => {
        if (!db.objectStoreNames.contains(POSTS)) db.createObjectStore(POSTS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
      },
      // A `deleteDatabase` (the device wipe) asks every connection to go: this one does, so the
      // delete completes instead of blocking on it - and ENDS, so no later call of this store
      // re-creates the wiped database. The next account's queue is a new store
      // (`startPublishQueue`), which opens afresh.
      onVersionChange: (event) => {
        if (event.newVersion !== null) return 'close';
        appendLog('[PUBLISH-QUEUE] store closed: the database is being deleted');
        return 'end';
      },
    });
  }

  /** A transaction on the queue's database (see {@link IdbConnection.transaction}). */
  private transaction(
    stores: string | string[],
    mode: IDBTransactionMode
  ): Promise<IDBTransaction> {
    return this.connection.transaction(stores, mode);
  }

  /**
   * Queues a post and its files in ONE transaction: either the post and every byte it names are on
   * the device, or nothing is. The files are read BEFORE the transaction opens, because an IndexedDB
   * transaction commits on its own as soon as it waits on anything else.
   */
  async enqueue(post: QueuedPost, files: File[]): Promise<void> {
    const buffers = await Promise.all(files.map((f) => f.arrayBuffer()));
    const tx = await this.transaction([POSTS, FILES], 'readwrite');
    const done = idbCommitted(tx);
    tx.objectStore(POSTS).put(post);
    files.forEach((f, i) => {
      const record: QueuedFile = { bytes: buffers[i], name: f.name, type: f.type };
      tx.objectStore(FILES).put(record, fileKey(post.id, i));
    });
    await done;
  }

  /** Every queued post, oldest first. */
  async list(): Promise<QueuedPost[]> {
    const tx = await this.transaction(POSTS, 'readonly');
    const all = (await idbRequest(tx.objectStore(POSTS).getAll())) as QueuedPost[];
    return all.sort((a, b) => a.queuedAt - b.queuedAt || a.id.localeCompare(b.id));
  }

  /** One queued post, or `null` once it is gone (published or deleted). */
  async get(postId: string): Promise<QueuedPost | null> {
    const tx = await this.transaction(POSTS, 'readonly');
    const row = await idbRequest(tx.objectStore(POSTS).get(postId));
    return (row as QueuedPost | undefined) ?? null;
  }

  /**
   * The bytes of media `index`.
   *
   * @throws QueuedFileMissingError when the record is there and its bytes are not.
   */
  async readFile(postId: string, index: number): Promise<QueuedFile> {
    const tx = await this.transaction(FILES, 'readonly');
    const file = (await idbRequest(tx.objectStore(FILES).get(fileKey(postId, index)))) as
      | QueuedFile
      | undefined;
    if (!file) throw new QueuedFileMissingError(postId, index);
    return file;
  }

  /**
   * The RUNNER writes its copy of the record - only if it is still queued, and never over the
   * member's marks ({@link runnerWrite}, read and written in ONE transaction). With `bytes`, the
   * media's bytes are replaced in the SAME transaction (the prepared file takes the place of the
   * original the moment the record says so).
   *
   * @returns `false` when the post is no longer queued and nothing was written.
   */
  async update(post: QueuedPost, bytes?: { index: number; file: QueuedFile }): Promise<boolean> {
    const tx = await this.transaction([POSTS, FILES], 'readwrite');
    const done = idbCommitted(tx);
    const posts = tx.objectStore(POSTS);
    let written = false;
    const read = posts.get(post.id);
    read.onsuccess = () => {
      if (!read.result) return;
      written = true;
      posts.put(runnerWrite(read.result as QueuedPost, post));
      if (bytes) tx.objectStore(FILES).put(bytes.file, fileKey(post.id, bytes.index));
    };
    await done;
    return written;
  }

  /**
   * The MEMBER's Delete, Pause, Resume or Retry, applied to the stored record in one transaction.
   *
   * @returns the record as written, or `null` when the post is no longer queued.
   */
  async mark(postId: string, marks: MemberMarks): Promise<QueuedPost | null> {
    const tx = await this.transaction(POSTS, 'readwrite');
    const done = idbCommitted(tx);
    const posts = tx.objectStore(POSTS);
    let written: QueuedPost | null = null;
    const read = posts.get(postId);
    read.onsuccess = () => {
      if (!read.result) return;
      written = markedPost(read.result as QueuedPost, marks);
      posts.put(written);
    };
    await done;
    return written;
  }

  /** Removes a post and every byte it named (published, or deleted by the member). */
  async remove(postId: string): Promise<void> {
    const tx = await this.transaction([POSTS, FILES], 'readwrite');
    const done = idbCommitted(tx);
    tx.objectStore(POSTS).delete(postId);
    tx.objectStore(FILES).delete(IDBKeyRange.bound(`${postId}/`, `${postId}/￿`));
    await done;
  }

  /** Closes the connection (sign-out); the next call opens it again. */
  async close(): Promise<void> {
    await this.connection.close();
  }
}
