/**
 * The durable journal of the sealed state writes this device has BEGUN and not ended.
 *
 * Distributing a seed (an MLS frame) and recording a row (an HTTP call) are two operations in two
 * services, so a crash between them must leave something to resume from or a record nobody can open
 * stays on the server for ever (sealed-names, slice E1b, design section 5, B2). The intent is
 * persisted BEFORE anything leaves the device and is resumed at every boot until it ends.
 *
 * What it holds is ciphertext and ids only (the parts the server will receive anyway). The seed and
 * the Ed25519 signing secret are in the sealed Graine session store, keyed by `sessionId`: this
 * journal sits in `localStorage` (the shape of `stateSeedNotes.ts`) and must never hold a secret.
 *
 * One entry per record: a newer write of the same record replaces an ended one only (a live intent
 * is resumed first, see `stateWriter.ts`).
 */

import { ACCOUNT_KEY } from '../accountLocalKeys';
import { forgetWorkspaceRecord } from './workspaceRecords';
import { isStateChannelId } from './stateScope';
import type { StateRecordKind } from '$lib/services/ChannelService';

/** How far a write got: `sealed` (persisted only), `put` (the row is pending), `distributed` (the seed left). */
type StateIntentPhase = 'sealed' | 'put' | 'distributed';

/** What a resumed write needs, and nothing secret. */
export interface StateWriteIntent {
  /** A name's kind, or `nickname` (one member's record, named by the journal key's text). */
  kind: StateRecordKind | 'nickname';
  /** The salon, for a salon record. */
  channelId?: string;
  /**
   * A nickname record only: whether its sealed body is a reset. A CLEAR column the server decides who
   * may write it by (never the text), kept so a resumed PUT states the same thing the seal did.
   */
  isReset?: boolean;
  counter: number;
  sessionId: string;
  basedOnPlainRev: number;
  originHint: 'authored' | 'mirrored';
  nonce: string;
  ciphertext: string;
  signature: string;
  phase: StateIntentPhase;
}

type Intents = Record<string, Record<string, StateWriteIntent>>;

const PHASES: ReadonlySet<string> = new Set(['sealed', 'put', 'distributed']);

function isIntent(value: unknown): value is StateWriteIntent {
  if (!value || typeof value !== 'object') return false;
  const i = value as Partial<StateWriteIntent>;
  if (i.kind === 'nickname' && typeof i.isReset !== 'boolean') {
    // The PUT must say what the seal says: a nickname intent without it is malformed, never defaulted.
    console.error('[STATE] ACCUSATION: a nickname write intent without isReset is dropped');
    return false;
  }
  return (
    (i.kind === 'community' || i.kind === 'salon' || i.kind === 'roles' || i.kind === 'nickname') &&
    (i.kind === 'nickname' ? typeof i.isReset === 'boolean' : i.isReset === undefined) &&
    typeof i.counter === 'number' &&
    Number.isSafeInteger(i.counter) &&
    typeof i.sessionId === 'string' &&
    typeof i.basedOnPlainRev === 'number' &&
    (i.originHint === 'authored' || i.originHint === 'mirrored') &&
    typeof i.nonce === 'string' &&
    typeof i.ciphertext === 'string' &&
    typeof i.signature === 'string' &&
    typeof i.phase === 'string' &&
    PHASES.has(i.phase)
  );
}

function readAll(userId: string): Intents {
  let raw: string | null;
  try {
    raw = localStorage.getItem(ACCOUNT_KEY.stateWriteIntents(userId));
  } catch (error) {
    console.warn(`[STATE] the write intents could not be read: ${String(error)}`);
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn(`[STATE] the write intents are not JSON, read as none: ${String(error)}`);
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};
  const out: Intents = {};
  for (const [workspaceId, byRecord] of Object.entries(parsed as Record<string, unknown>)) {
    if (!byRecord || typeof byRecord !== 'object') continue;
    const kept: Record<string, StateWriteIntent> = {};
    for (const [stateChannelId, intent] of Object.entries(byRecord as Record<string, unknown>)) {
      if (isStateChannelId(stateChannelId) && isIntent(intent)) kept[stateChannelId] = intent;
    }
    if (Object.keys(kept).length > 0) out[workspaceId] = kept;
  }
  return out;
}

/** @returns whether the journal was written (a refusal is the caller's to treat: nothing may leave). */
function writeAll(userId: string, intents: Intents): boolean {
  try {
    if (Object.keys(intents).length === 0) {
      localStorage.removeItem(ACCOUNT_KEY.stateWriteIntents(userId));
    } else {
      localStorage.setItem(ACCOUNT_KEY.stateWriteIntents(userId), JSON.stringify(intents));
    }
    return true;
  } catch (error) {
    console.error(`[STATE] the write intents could not be written: ${String(error)}`);
    return false;
  }
}

/**
 * Persists (or advances) the intent of one record, COMPARE-AND-SET on the session: an existing intent
 * of ANOTHER session is never overwritten (that session's seed and signing secret would be orphaned
 * in the store), so a stale resume or a gesture racing one cannot erase what it does not hold.
 *
 * @returns false when the journal could not be written, or holds another session's intent: the
 *   caller must NOT let anything leave the device, since a crash after that would leave nothing to
 *   resume from.
 */
export function saveStateIntent(
  userId: string,
  workspaceId: string,
  stateChannelId: string,
  intent: StateWriteIntent
): boolean {
  if (!isStateChannelId(stateChannelId)) {
    console.warn(`[STATE] not journaling a text that is not a state record`);
    return false;
  }
  const all = readAll(userId);
  const held = all[workspaceId]?.[stateChannelId];
  if (held && held.sessionId !== intent.sessionId) {
    console.warn(
      `[STATE] not journaling session ${intent.sessionId.slice(0, 8)}: the record holds the intent of session ${held.sessionId.slice(0, 8)}`
    );
    return false;
  }
  (all[workspaceId] ??= {})[stateChannelId] = intent;
  console.debug(
    `[STATE] intent ${stateChannelId.slice(0, 20)} counter ${intent.counter} phase ${intent.phase}`
  );
  return writeAll(userId, all);
}

/** The intent of one record, or null. */
export function stateIntentOf(
  userId: string,
  workspaceId: string,
  stateChannelId: string
): StateWriteIntent | null {
  return readAll(userId)[workspaceId]?.[stateChannelId] ?? null;
}

/** Every intent not yet ended, for the boot resume. */
export function pendingStateIntents(
  userId: string
): { workspaceId: string; stateChannelId: string; intent: StateWriteIntent }[] {
  const out: { workspaceId: string; stateChannelId: string; intent: StateWriteIntent }[] = [];
  for (const [workspaceId, byRecord] of Object.entries(readAll(userId))) {
    for (const [stateChannelId, intent] of Object.entries(byRecord)) {
      out.push({ workspaceId, stateChannelId, intent });
    }
  }
  return out;
}

/**
 * Ends the intent of `sessionId` (confirmed, lost, or refused for good): COMPARE-AND-SET, it ends only
 * the intent of the session the caller holds. A later write's intent of the same record stays.
 */
export function endStateIntent(
  userId: string,
  workspaceId: string,
  stateChannelId: string,
  sessionId: string
): void {
  const all = readAll(userId);
  const held = all[workspaceId]?.[stateChannelId];
  if (!held) return;
  if (held.sessionId !== sessionId) {
    console.info(
      `[STATE] intent of session ${sessionId.slice(0, 8)} left alone: the record now holds session ${held.sessionId.slice(0, 8)}`
    );
    return;
  }
  delete all[workspaceId][stateChannelId];
  if (Object.keys(all[workspaceId]).length === 0) delete all[workspaceId];
  console.debug(`[STATE] intent ${stateChannelId.slice(0, 20)} ended`);
  writeAll(userId, all);
}

/** Forgets every intent of `workspaceId` (the community left this device). */
export function forgetStateIntents(userId: string, workspaceId: string): void {
  forgetWorkspaceRecord(userId, workspaceId, readAll, (id, records) => void writeAll(id, records));
}

/** Failed drops after which a session id is left alone (counted, never timed). */
const MAX_SESSION_DROP_FAILURES = 5;

type Drops = Record<string, number>;

function readDrops(userId: string): Drops {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(ACCOUNT_KEY.stateSessionDrops(userId)) ?? '{}'
    );
    const out: Drops = {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [id, n] of Object.entries(parsed)) {
      out[id] = typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0;
    }
    return out;
  } catch (error) {
    console.warn(`[STATE] the session drop list could not be read, read as none: ${String(error)}`);
    return {};
  }
}

function writeDrops(userId: string, drops: Drops): boolean {
  try {
    if (Object.keys(drops).length === 0) {
      localStorage.removeItem(ACCOUNT_KEY.stateSessionDrops(userId));
    } else {
      localStorage.setItem(ACCOUNT_KEY.stateSessionDrops(userId), JSON.stringify(drops));
    }
    return true;
  } catch (error) {
    console.error(`[STATE] the session drop list could not be written: ${String(error)}`);
    return false;
  }
}

/**
 * Names a session of an ended write that MUST be dropped from the store (its signing secret with it),
 * BEFORE the intent ends: a drop that then fails leaves a name the next resume drains, never an
 * unnamed session holding a secret.
 */
export function queueSessionDrop(userId: string, sessionId: string): void {
  const drops = readDrops(userId);
  if (sessionId in drops) return;
  drops[sessionId] = 0;
  writeDrops(userId, drops);
}

/** The sessions still owed a drop and not yet given up on, for the resume. */
export function pendingSessionDrops(userId: string): string[] {
  return Object.entries(readDrops(userId))
    .filter(([, failures]) => failures < MAX_SESSION_DROP_FAILURES)
    .map(([id]) => id);
}

/**
 * A drop of `sessionId` failed: counts it. At the limit the id is logged ONCE at ERROR as a stuck
 * drop and no longer retried; it stays named in the list until the account wipe.
 */
export function noteSessionDropFailure(userId: string, sessionId: string, reason: string): void {
  const drops = readDrops(userId);
  const failures = (drops[sessionId] ?? 0) + 1;
  drops[sessionId] = failures;
  if (failures === MAX_SESSION_DROP_FAILURES) {
    console.error(
      `[STATE] STUCK DROP: session ${sessionId.slice(0, 8)} of an ended write could not be dropped ${failures} times, no longer retried: ${reason}`
    );
  }
  writeDrops(userId, drops);
}

/** The session was dropped: its name leaves the list. */
export function clearSessionDrop(userId: string, sessionId: string): void {
  const drops = readDrops(userId);
  if (!(sessionId in drops)) return;
  delete drops[sessionId];
  writeDrops(userId, drops);
}
