/**
 * Where the resumable upload SESSIONS live (slice 3 of moving media-service's state to Postgres,
 * docs/wiki/services/media-state-postgres.md, "Moving the state to Postgres (owner, 2026-12-05)"): one row per session and one
 * per part received, so ANY replica can take the next part, answer the status, or run the
 * `complete` - the state the per-session sidecar file and the replica's memory used to hold.
 *
 * `PostgresUploadSessionStore` (upload-session-store-postgres.ts) in every estate;
 * {@link MemoryUploadSessionStore} in the specs, with the same semantics: one shared instance is two
 * replicas.
 *
 * THE BYTES ARE NOT HERE. A part's bytes are an object of their own in the object store, under a key
 * minted per ATTEMPT ({@link stagingPartKey}); the part row names it. A re-sent part writes a whole
 * new object and switches its row to it in one statement, so a part is never half old, half new, and
 * the object a `complete` reads is never rewritten under it.
 *
 * WHO MAY CHANGE A SESSION is decided on its row, under its row lock, by facts:
 *  - a `complete` CLAIMS the session (`completingBoot`, this replica's boot): no part is recorded and
 *    no disposal happens while that boot's liveness lock is held - and once it is free the process
 *    that claimed it is gone, so the next caller takes over. No timer.
 *  - a session that is gone (cancelled, expired, erased) refuses every part: the replica that wrote
 *    the part's object deletes it itself.
 */
import { randomUUID } from 'crypto';
import { effectiveSessionExpiry } from './upload-session';

/** The key prefix of every staged part in the object store. Never a media id: those are bare UUIDs. */
export const UPLOAD_STAGING_PREFIX = 'upload-staging/';

/** The prefix under which one session's staged parts live: what its disposal lists and deletes. */
export function stagingPrefixOf(sessionId: string): string {
  return `${UPLOAD_STAGING_PREFIX}${sessionId}/`;
}

/** A fresh key for one ATTEMPT at one part: never reused, so a retry never rewrites what was read. */
export function stagingPartKey(sessionId: string, index: number): string {
  return `${stagingPrefixOf(sessionId)}${index}-${randomUUID()}`;
}

/**
 * A fresh key for one CHUNK of a legacy chunk upload (slice 3b): the route carries no index, so the
 * key names none - the order is the part row's, assigned by the database when the chunk is recorded.
 */
export function stagingChunkKey(sessionId: string): string {
  return `${stagingPrefixOf(sessionId)}c-${randomUUID()}`;
}

/** The session id a staging key belongs to, or null for a key that is not one. */
export function sessionIdOfStagingKey(key: string): string | null {
  if (!key.startsWith(UPLOAD_STAGING_PREFIX)) return null;
  const id = key.slice(UPLOAD_STAGING_PREFIX.length).split('/')[0];
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

/** One session as its row holds it. */
export interface StoredSession {
  id: string;
  ownerId: string;
  retentionClass?: string;
  /**
   * The declared size. For a legacy chunk session ({@link isChunkSession}): the total a `chat-reel`
   * declared at init, or 0 when nothing was declared.
   */
  totalBytes: number;
  /** The part size; 0 marks a LEGACY CHUNK session (no resumable session declares less than 1024). */
  partBytes: number;
  /** The 20 public header bytes of a `segmented-v1` blob; absent for a `single-block` one. */
  headerHex?: string;
  /** `single-block`, or absent for `segmented-v1`. */
  encoding?: string;
  createdAt: number;
  /** Absolute: the resume window runs from the opening, never extended by activity. */
  expiresAt: number;
  /**
   * True from the moment a part STARTED to arrive, and never reset: such a session is held for its
   * whole window, not the short one of a session nobody ever sent a byte to.
   */
  touched: boolean;
  /** The id `complete` registers, written before the store is: a retried `complete` reuses it. */
  intendedMediaId?: string;
  /** The memo that answers a repeated `complete` with the same id. */
  completed?: { mediaId: string; at: number };
  /** The boot running a `complete` of this session now, or null. */
  completingBoot: number | null;
  /**
   * True from the insert until the daily budget is reserved ({@link UploadSessionStore.settleBudget}).
   * A row whose budget may still be refused is its opener's alone to count: it never weighs on the
   * staging cap of other members, who would be refused by a session that is about to vanish.
   */
  budgetPending: boolean;
  /** SHA-256 hex of the session's upload ticket ((`upload-ticket.ts`)); absent without one. */
  ticketHash?: string;
}

/**
 * Whether `s` is a legacy chunk session: the `upload/chunk/*` routes' row, which has no declared
 * part size. Such a session is never counted against the resumable sessions' caps, and the resumable
 * routes never see it.
 */
export function isChunkSession(s: Pick<StoredSession, 'partBytes'>): boolean {
  return s.partBytes === 0;
}

/**
 * One part received: the object its bytes are in, and for part 0 its first 20 bytes. A chunk of a
 * legacy chunk session carries its `size` instead (the head is null): the sizes sum to what the
 * member's budget and the 100 MB ceiling are judged on.
 */
export interface StoredPart {
  index: number;
  key: string;
  headHex: string | null;
  size?: number;
}

/** What {@link UploadSessionStore.insertUnderCaps} judges an `init` against. */
export interface SessionCaps {
  maxOpenPerOwner: number;
  maxStagedBytes: number;
  maxOwnerStagedBytes: number;
  /** The short window of an untouched session ({@link effectiveSessionExpiry}). */
  emptyTtlMs: number;
  /** A session past its effective expiry counts for nothing: it is being disposed. */
  now: number;
}

/** Which cap refused an `init`, with the counts it judged; null when it may open. */
export type CapRefusal = {
  cap: 'owner-bytes' | 'owner-open' | 'staging';
  open: number;
  ownerStaged: number;
  staged: number;
} | null;

/** Why a session refused a change: it is gone, completed, or a LIVE boot is completing it. */
export type SessionClosed = 'gone' | 'completed' | 'completing';

export type PartOutcome =
  | { recorded: true; replaced: string | null }
  | { recorded: false; why: SessionClosed };

/** What {@link UploadSessionStore.appendChunkPart} answers: where the chunk went, or why it did not. */
export type ChunkOutcome =
  | { recorded: true; index: number; receivedBytes: number }
  | { recorded: false; why: SessionClosed | 'over-cap' };

export type ClaimOutcome =
  | { claimed: true; session: StoredSession; parts: StoredPart[] }
  | { claimed: false; why: SessionClosed; session?: StoredSession };

export type RemoveOutcome =
  | { removed: true; session: StoredSession }
  | { removed: false; why: 'gone' | 'completing' | 'completed' | 'not-expired' };

/**
 * What a disposal requires of the row it removes, judged under the row lock: a cancel never removes
 * a session completed meanwhile (`open`), an expiry never one a `complete` just gave a fresh window
 * (`expiredAt`). An erasure requires nothing.
 */
export interface RemoveGuard {
  open?: boolean;
  expiredAt?: { now: number; emptyTtlMs: number };
}

/** Why `guard` keeps `s`, or null when it may be removed. Shared by both stores. */
export function guardRefusal(
  s: StoredSession,
  guard: RemoveGuard
): 'completed' | 'not-expired' | null {
  if (guard.open && s.completed) return 'completed';
  if (
    guard.expiredAt &&
    effectiveSessionExpiry(s, guard.expiredAt.emptyTtlMs) > guard.expiredAt.now
  ) {
    return 'not-expired';
  }
  return null;
}

/** The rows of the upload sessions. Every method is one transaction. */
export interface UploadSessionStore {
  /**
   * Inserts `session` if the open-session caps allow it, judged and written under ONE lock, so two
   * `init`s on two replicas never both pass a cap. Returns the refusal, or null once inserted.
   */
  insertUnderCaps(session: StoredSession, caps: SessionCaps): Promise<CapRefusal>;
  /**
   * Inserts a legacy chunk session's row if its owner has fewer than `maxOpen` chunk sessions open
   * at `now`, judged and written under ONE lock (two `init`s on two replicas never both pass).
   * Chunk sessions are counted among themselves only, never against the resumable sessions'
   * ({@link judgeCaps}). Returns the refusal (how many were open), or null once inserted.
   */
  insertChunkSession(
    session: StoredSession,
    maxOpen: number,
    now: number
  ): Promise<{ open: number } | null>;
  /**
   * Appends one chunk whose object is fully written to a chunk session, as the NEXT part: the index
   * is assigned here, under the row lock, so the order is the arbiter's, never the client's.
   * Refused when the session is gone, completed or being completed by a live boot, or when the
   * chunks would then total more than `capBytes` (nothing is recorded then).
   */
  appendChunkPart(
    id: string,
    chunk: { key: string; size: number },
    capBytes: number
  ): Promise<ChunkOutcome>;
  /** The daily budget is reserved: the session now weighs on every member's staging cap. */
  settleBudget(id: string): Promise<void>;
  /** The session and its parts, or null. */
  get(id: string): Promise<{ session: StoredSession; parts: StoredPart[] } | null>;
  /** Marks a part as started ({@link StoredSession.touched}); a no-op on a closed session. */
  touch(id: string): Promise<void>;
  /**
   * Records a part whose object is fully written: refused when the session is gone, completed or
   * being completed by a live boot. Returns the key the part named before (a re-sent part), which
   * the caller deletes.
   */
  recordPart(id: string, part: StoredPart): Promise<PartOutcome>;
  /** Claims the session for a `complete` by `bootId`; the parts as they are at that instant. */
  claimCompletion(id: string, bootId: number): Promise<ClaimOutcome>;
  /** Records the media id a claimed `complete` will register, BEFORE the store is written. */
  setIntendedMediaId(id: string, mediaId: string): Promise<void>;
  /** The claimed `complete` registered `mediaId`: the memo, its window, the part rows gone. */
  finishCompletion(id: string, mediaId: string, at: number, expiresAt: number): Promise<void>;
  /**
   * Gives a claim back (a `complete` that failed); a no-op when `bootId` no longer holds it.
   * Returns whether a claim of `bootId` was there to give back.
   */
  releaseCompletion(id: string, bootId: number): Promise<boolean>;
  /** Deletes the session and its part rows, unless a live boot is completing it or `guard` keeps it. */
  remove(id: string, guard?: RemoveGuard): Promise<RemoveOutcome>;
  /** The sessions past their effective expiry at `now`. */
  expiredIds(now: number, emptyTtlMs: number): Promise<string[]>;
  /** Every session `ownerId` opened, completed ones included. */
  idsOwnedBy(ownerId: string): Promise<string[]>;
  /** Which of `ids` still have a row. */
  existing(ids: string[]): Promise<Set<string>>;
}

/** The judgement of one cap set, shared by both stores so the specs judge the real thing. */
export function judgeCaps(
  rows: Iterable<StoredSession>,
  ownerId: string,
  total: number,
  caps: SessionCaps
): CapRefusal {
  let open = 0;
  let staged = 0;
  let ownerStaged = 0;
  for (const s of rows) {
    if (isChunkSession(s)) continue;
    if (s.completed || effectiveSessionExpiry(s, caps.emptyTtlMs) <= caps.now) continue;
    // A row still awaiting its budget (it may vanish at once) weighs on its own opener only.
    if (!s.budgetPending || s.ownerId === ownerId) staged += s.totalBytes;
    if (s.ownerId === ownerId) {
      open += 1;
      ownerStaged += s.totalBytes;
    }
  }
  const counts = { open, ownerStaged, staged };
  if (ownerStaged + total > caps.maxOwnerStagedBytes) return { cap: 'owner-bytes', ...counts };
  if (open >= caps.maxOpenPerOwner) return { cap: 'owner-open', ...counts };
  if (staged + total > caps.maxStagedBytes) return { cap: 'staging', ...counts };
  return null;
}

/** How many chunk sessions `ownerId` has open at `now` (not completed, inside their window). */
export function countOpenChunkSessions(
  rows: Iterable<StoredSession>,
  ownerId: string,
  now: number
): number {
  let open = 0;
  for (const s of rows) {
    if (!isChunkSession(s) || s.ownerId !== ownerId) continue;
    if (s.completed || s.expiresAt <= now) continue;
    open += 1;
  }
  return open;
}

/**
 * The sessions in memory, for the specs: the semantics of the Postgres store, each call one
 * synchronous run (what the row lock gives the real one). `isLive` is the liveness of a boot - the
 * memory index backend's, so a spec that kills a boot frees its claims as a process's death frees
 * its lock.
 */
export class MemoryUploadSessionStore implements UploadSessionStore {
  readonly sessions = new Map<string, StoredSession>();
  readonly parts = new Map<string, Map<number, StoredPart>>();

  constructor(private readonly isLive: (bootId: number) => boolean = () => true) {}

  /** Whether a session holds a reservation: it exists and is not completed. */
  isOpen(id: string): boolean {
    const s = this.sessions.get(id);
    return s !== undefined && !s.completed;
  }

  private closedBy(s: StoredSession | undefined): SessionClosed | null {
    if (!s) return 'gone';
    if (s.completed) return 'completed';
    if (s.completingBoot !== null && this.isLive(s.completingBoot)) return 'completing';
    return null;
  }

  async insertUnderCaps(session: StoredSession, caps: SessionCaps): Promise<CapRefusal> {
    const refused = judgeCaps(this.sessions.values(), session.ownerId, session.totalBytes, caps);
    if (refused) return refused;
    this.sessions.set(session.id, { ...session });
    this.parts.set(session.id, new Map());
    return null;
  }

  async insertChunkSession(
    session: StoredSession,
    maxOpen: number,
    now: number
  ): Promise<{ open: number } | null> {
    const open = countOpenChunkSessions(this.sessions.values(), session.ownerId, now);
    if (open >= maxOpen) return { open };
    this.sessions.set(session.id, { ...session });
    this.parts.set(session.id, new Map());
    return null;
  }

  async appendChunkPart(
    id: string,
    chunk: { key: string; size: number },
    capBytes: number
  ): Promise<ChunkOutcome> {
    const s = this.sessions.get(id);
    const why = this.closedBy(s);
    if (why) return { recorded: false, why };
    const session = s as StoredSession;
    const table = this.parts.get(id) as Map<number, StoredPart>;
    const held = [...table.values()];
    const receivedBytes = held.reduce((sum, p) => sum + (p.size ?? 0), 0) + chunk.size;
    if (receivedBytes > capBytes) return { recorded: false, why: 'over-cap' };
    // A claim of a boot that is gone is taken over: nobody is completing this session any more.
    session.completingBoot = null;
    session.touched = true;
    const index = held.reduce((max, p) => Math.max(max, p.index), -1) + 1;
    table.set(index, { index, key: chunk.key, headHex: null, size: chunk.size });
    return { recorded: true, index, receivedBytes };
  }

  async get(id: string): Promise<{ session: StoredSession; parts: StoredPart[] } | null> {
    const s = this.sessions.get(id);
    if (!s) return null;
    return { session: { ...s }, parts: this.partsOf(id) };
  }

  private partsOf(id: string): StoredPart[] {
    return [...(this.parts.get(id)?.values() ?? [])]
      .map((p) => ({ ...p }))
      .sort((a, b) => a.index - b.index);
  }

  async settleBudget(id: string): Promise<void> {
    const s = this.sessions.get(id);
    if (s) s.budgetPending = false;
  }

  async touch(id: string): Promise<void> {
    const s = this.sessions.get(id);
    if (s && !s.completed) s.touched = true;
  }

  async recordPart(id: string, part: StoredPart): Promise<PartOutcome> {
    const s = this.sessions.get(id);
    const why = this.closedBy(s);
    if (why) return { recorded: false, why };
    const session = s as StoredSession;
    // A claim of a boot that is gone is taken over: nobody is completing this session any more.
    session.completingBoot = null;
    session.touched = true;
    const table = this.parts.get(id) as Map<number, StoredPart>;
    const replaced = table.get(part.index)?.key ?? null;
    table.set(part.index, { ...part });
    return { recorded: true, replaced };
  }

  async claimCompletion(id: string, bootId: number): Promise<ClaimOutcome> {
    const s = this.sessions.get(id);
    const why = this.closedBy(s);
    if (why) return { claimed: false, why, ...(s ? { session: { ...s } } : {}) };
    const session = s as StoredSession;
    session.completingBoot = bootId;
    return { claimed: true, session: { ...session }, parts: this.partsOf(id) };
  }

  async setIntendedMediaId(id: string, mediaId: string): Promise<void> {
    const s = this.sessions.get(id);
    if (s) s.intendedMediaId = mediaId;
  }

  async finishCompletion(
    id: string,
    mediaId: string,
    at: number,
    expiresAt: number
  ): Promise<void> {
    const s = this.sessions.get(id);
    if (!s) return;
    s.completed = { mediaId, at };
    s.expiresAt = expiresAt;
    s.completingBoot = null;
    this.parts.set(id, new Map());
  }

  async releaseCompletion(id: string, bootId: number): Promise<boolean> {
    const s = this.sessions.get(id);
    if (!s || s.completingBoot !== bootId) return false;
    s.completingBoot = null;
    return true;
  }

  async remove(id: string, guard: RemoveGuard = {}): Promise<RemoveOutcome> {
    const s = this.sessions.get(id);
    if (!s) return { removed: false, why: 'gone' };
    if (s.completingBoot !== null && this.isLive(s.completingBoot)) {
      return { removed: false, why: 'completing' };
    }
    const kept = guardRefusal(s, guard);
    if (kept) return { removed: false, why: kept };
    this.sessions.delete(id);
    this.parts.delete(id);
    return { removed: true, session: { ...s } };
  }

  async expiredIds(now: number, emptyTtlMs: number): Promise<string[]> {
    return [...this.sessions.values()]
      .filter((s) => effectiveSessionExpiry(s, emptyTtlMs) <= now)
      .map((s) => s.id);
  }

  async idsOwnedBy(ownerId: string): Promise<string[]> {
    return [...this.sessions.values()].filter((s) => s.ownerId === ownerId).map((s) => s.id);
  }

  async existing(ids: string[]): Promise<Set<string>> {
    return new Set(ids.filter((id) => this.sessions.has(id)));
  }
}
