/**
 * What this device opened of a community's sealed nickname records, and the ONE rule that decides
 * whether a record or the server's plaintext names a member (sealed nicknames, step N3).
 *
 * No imports on purpose: `repair.ts` forgets a community's copy when it leaves the device, and the
 * reader (`nicknameReader.ts`) imports `repair.ts`.
 *
 * Protocol: `docs/wiki/protocols/sealed-nicknames.md`, "N3 as built".
 */

/** A nickname this device opened, with the plaintext revision the record was sealed against. */
export interface OpenedNickname {
  /** `null` is a RESET: the member has no nickname. */
  nickname: string | null;
  basedOnPlainRev: number;
  /** Who minted the record (the row's clear column, vouched by the session's endorsement); checked by `authorizeOpenedNicknames`. */
  minterUserId?: string;
  /** The record's clear reset flag, which the reader already checked against the sealed text. */
  isReset?: boolean;
}

/** A community's opened nickname records, by membership row id (lower case). */
export type OpenedNicknames = ReadonlyMap<string, OpenedNickname>;

/** What a listing or an event says of one member: the plaintext and the revision it is at. */
export interface PlaintextNickname {
  nickname: string | null;
  /** The clear revision (`channel_members."nicknameRev"`); absent from a server that predates it. */
  rev?: number;
  /** The membership row id; absent from a server that predates it. */
  memberId?: string;
}

/** Why a verdict came out as it did: the log line and the tests read it. */
export type NicknameVerdict =
  | { source: 'record'; nickname: string | null; diverges: boolean }
  | {
      source: 'plaintext';
      nickname: string | null;
      why: 'no-identity' | 'no-record' | 'record-behind';
    };

const held = new Map<string, OpenedNicknames>();
/** workspace -> user -> the member row and revision the last statement of the server named. */
const identities = new Map<string, Map<string, { memberId: string; rev: number }>>();

/**
 * Notes which member row and revision the server's latest statement (a list entry, an event) named
 * for a user: the report comparison needs them, and the register keeps neither. A higher revision of
 * the same row replaces a lower; another row (a membership made afresh) replaces the old.
 */
export function noteNicknameIdentity(
  workspaceId: string,
  userId: string,
  identity: { memberId: string; rev: number }
): void {
  const ws = workspaceId.toLowerCase();
  const byUser = identities.get(ws) ?? new Map();
  const user = userId.trim().toLowerCase();
  const known = byUser.get(user);
  const memberId = identity.memberId.toLowerCase();
  if (known && known.memberId === memberId && known.rev > identity.rev) return;
  byUser.set(user, { memberId, rev: identity.rev });
  identities.set(ws, byUser);
}

/** The identity last noted for a user of a community, or undefined. */
export function heldNicknameIdentity(
  workspaceId: string,
  userId: string
): { memberId: string; rev: number } | undefined {
  return identities.get(workspaceId.toLowerCase())?.get(userId.trim().toLowerCase());
}

/**
 * A counter bumped by every one-member merge ({@link mergeOpenedNickname}): a list-level read takes
 * its value BEFORE its records request starts, and its hold then keeps every member merged since.
 */
let mergeCounter = 0;
/** workspace -> member -> the counter value of its latest merge. */
const merges = new Map<string, Map<string, number>>();

/** The merge counter now: a list-level read takes it before it asks for the records. */
export function openedNicknamesMark(): number {
  return mergeCounter;
}

/**
 * Remembers a community's opened records, replacing what was held (a read is a whole snapshot).
 *
 * `since` is the {@link openedNicknamesMark} the reading list read took BEFORE its request: a member
 * merged after it (the record-written signal path) was read NEWER than this snapshot, so that member's
 * held state survives the hold instead of being overwritten by the older answer. Returns the snapshot
 * actually held, which the caller resolves against.
 */
export function holdOpenedNicknames(
  workspaceId: string,
  opened: OpenedNicknames,
  since?: number
): OpenedNicknames {
  const ws = workspaceId.toLowerCase();
  let next = opened;
  if (since !== undefined) {
    const copy = new Map(opened);
    let kept = 0;
    for (const [memberId, mark] of merges.get(ws) ?? []) {
      if (mark <= since) continue;
      const newer = held.get(ws)?.get(memberId);
      if (newer) copy.set(memberId, newer);
      else copy.delete(memberId);
      kept++;
    }
    if (kept > 0) {
      console.info(
        `[NICKNAME] ${kept} member record(s) of community ${ws.slice(0, 8)} were read newer than the list's: kept`
      );
      next = copy;
    }
  }
  held.set(ws, next);
  return next;
}

/** The records the last read of the community opened, or undefined before any read. */
export function heldOpenedNicknames(workspaceId: string): OpenedNicknames | undefined {
  return held.get(workspaceId.toLowerCase());
}

/**
 * Replaces ONE member's record in the community's held snapshot (the record-written signal path reads
 * one member's record, never the whole table). A null record removes the member: the plaintext then
 * names them. Returns the new snapshot.
 */
export function mergeOpenedNickname(
  workspaceId: string,
  memberId: string,
  record: OpenedNickname | null
): OpenedNicknames {
  const ws = workspaceId.toLowerCase();
  const next = new Map(held.get(ws) ?? []);
  if (record) next.set(memberId.toLowerCase(), record);
  else next.delete(memberId.toLowerCase());
  held.set(ws, next);
  const byMember = merges.get(ws) ?? new Map();
  byMember.set(memberId.toLowerCase(), ++mergeCounter);
  merges.set(ws, byMember);
  return next;
}

/** The user a membership row id was last noted for in a community, or undefined. */
export function heldUserOfMember(workspaceId: string, memberId: string): string | undefined {
  const wanted = memberId.toLowerCase();
  for (const [userId, identity] of identities.get(workspaceId.toLowerCase()) ?? []) {
    if (identity.memberId === wanted) return userId;
  }
  return undefined;
}

/** The last PLAINTEXT statement of the server about a member (a list entry or an event). */
export interface PlaintextStatement extends PlaintextNickname {
  userId: string;
  [key: string]: unknown;
}

const statements = new Map<string, Map<string, PlaintextStatement>>();

/** Remembers the server's latest plaintext statement about a user, for a one-member re-resolve. */
export function noteNicknameStatement(workspaceId: string, statement: PlaintextStatement): void {
  const ws = workspaceId.toLowerCase();
  const byUser = statements.get(ws) ?? new Map();
  byUser.set(statement.userId.trim().toLowerCase(), statement);
  statements.set(ws, byUser);
}

/** The latest plaintext statement noted for a user of a community, or undefined. */
export function heldNicknameStatement(
  workspaceId: string,
  userId: string
): PlaintextStatement | undefined {
  return statements.get(workspaceId.toLowerCase())?.get(userId.trim().toLowerCase());
}

/** Forgets a community's records (it left this device, or the account changed). */
export function forgetOpenedNicknames(workspaceId: string): void {
  held.delete(workspaceId.toLowerCase());
  identities.delete(workspaceId.toLowerCase());
  statements.delete(workspaceId.toLowerCase());
  merges.delete(workspaceId.toLowerCase());
}

/** Forgets every community's records (tests, sign-out). */
export function resetOpenedNicknames(): void {
  held.clear();
  identities.clear();
  statements.clear();
  merges.clear();
}

/**
 * Decides which text names a member: the opened record's, but only where its `basedOnPlainRev` is AT
 * OR ABOVE the plaintext revision (a record the plaintext has passed was sealed before a later
 * write, a plaintext-only change such as the platform admin's clear, and says nothing about now).
 * Without a revision or a member id nothing can prove the record current, so the plaintext stays;
 * so it does with no record (a seed not held, a record that did not open, a writer that is off).
 *
 * `diverges` is set when the record wins with a text unlike the plaintext at the same revision: no
 * honest writer produces it, the caller says so. Pure.
 */
export function resolveNickname(
  entry: PlaintextNickname,
  opened: OpenedNicknames | undefined | null
): NicknameVerdict {
  if (!entry.memberId || typeof entry.rev !== 'number') {
    return { source: 'plaintext', nickname: entry.nickname, why: 'no-identity' };
  }
  const record = opened?.get(entry.memberId.toLowerCase());
  if (!record) return { source: 'plaintext', nickname: entry.nickname, why: 'no-record' };
  if (record.basedOnPlainRev < entry.rev) {
    return { source: 'plaintext', nickname: entry.nickname, why: 'record-behind' };
  }
  return {
    source: 'record',
    nickname: record.nickname,
    diverges: record.nickname !== entry.nickname,
  };
}

/** What a moderator's device concludes of the text a reporter carried, against the record it holds. */
export type CarriedTextCheck =
  | { verdict: 'confirmed' }
  | { verdict: 'differs'; recordNickname: string | null }
  | { verdict: 'unchecked'; why: 'no-identity' | 'no-record' | 'record-behind' };

/**
 * Compares the text a report CARRIED (the reporter's word, which the server could not check) with
 * the record this device opened for the member, under the same freshness rule as
 * {@link resolveNickname}. The report names the version shown, which the member row's current
 * revision identifies, so the current record is the one that can speak for it.
 *
 * `confirmed`: the sealed text is the carried text. `differs`: it is not, and the device's own copy is
 * returned for the moderator to read. `unchecked`: this device cannot say (no seed, a record behind).
 * Pure.
 */
export function checkCarriedText(
  carried: string,
  current: PlaintextNickname,
  opened: OpenedNicknames | undefined | null
): CarriedTextCheck {
  const verdict = resolveNickname(current, opened);
  if (verdict.source === 'plaintext') return { verdict: 'unchecked', why: verdict.why };
  return verdict.nickname === carried
    ? { verdict: 'confirmed' }
    : { verdict: 'differs', recordNickname: verdict.nickname };
}
