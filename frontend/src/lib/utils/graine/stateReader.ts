/**
 * The device's reader of the sealed community state (sealed-names, slice E2): the community, salon
 * and role names a LIST shows come from the records this device OPENED, not from the server's
 * plaintext columns.
 *
 * What it does, in order, for one community: ask the server for the current records
 * (`GET workspace/:id/state-records`), and for each row find the stored session the row names, check
 * that the row's minter is the one the session's endorsement names, open the record, and note the
 * session (`stateSeedNotes.ts`, which keeps it past the retention sweep). A record whose seed this
 * device does not hold is ASKED FOR once per start and per listing change, never per read
 * ({@link claimStateAsk}).
 *
 * The plaintext stays the authority only where the sealed-names rules say it still is
 * ({@link listedName}): a record that mirrors an older plaintext revision (an old client renamed
 * after the record was written), or no record at all. Nothing here touches key handling: a record is
 * opened by the existing `openStateRecord` from a seed the frame handler already placed.
 *
 * Protocol: `docs/wiki/protocols/sealed-names.md`, slice E2.
 */

import type { GraineSignatureEngine } from '$lib/crypto/graineV2';
import type { IStorage } from '$lib/db/types';
import {
  channelService,
  type StateRecordRowDto,
  type StateRecordsAnswer,
} from '$lib/services/ChannelService';
import { fromBase64 } from '$lib/utils/hex';
import { noteMissingSeed } from './repair';
import { requireGraineRuntime, isGraineReady } from './runtime';
import { claimStateAsk, pruneStateAsks } from './stateReadLedger';
import { openStateRecord, stateRecordAuthorMatches, type StateRecordBody } from './stateRecord';
import { stateChannelIdOf, type NameStateScope, type StateScope } from './stateScope';
import { noteOpenedStateSession, notedStateNote } from './stateSeedNotes';

/** A name this device opened, with the plaintext revision the record mirrors. */
export interface OpenedName {
  name: string;
  basedOnPlainRev: number;
}

/** Everything a community's records said, as opened on this device. Absent = nothing opened. */
export interface OpenedCommunityState {
  community: (OpenedName & { slug: string }) | null;
  /** role id -> the record's `displayLabel`; `basedOnPlainRev` is the roles record's. */
  roles: { labels: Record<string, string>; basedOnPlainRev: number } | null;
  /** salon id (no `channel_` prefix) -> its opened name. */
  salons: Map<string, OpenedName>;
  /** The plaintext revisions the server answered with, read in the same snapshot as the records. */
  plainRevs: StateRecordsAnswer['plainRevs'];
}

/** What a read needs from outside; the default wiring is {@link defaultStateReaderDeps}. */
export interface StateReaderDeps {
  userId: string;
  storage: Pick<IStorage, 'getGraineSession'>;
  deviceKey: () => string;
  engine: () => GraineSignatureEngine;
  api: { getStateRecords(workspaceId: string): Promise<StateRecordsAnswer> };
  /** Asks a peer for the seed of a record (once; the ledger decides). */
  askForSeed: (stateChannelId: string, sessionId: string, minterUserId: string) => void;
}

function defaultStateReaderDeps(): StateReaderDeps {
  const rt = requireGraineRuntime('read a sealed state record');
  return {
    userId: rt.userId,
    storage: rt.storage,
    deviceKey: rt.deviceKey,
    engine: () => rt.mlsService.graineSignatureEngine(),
    api: channelService,
    askForSeed: (stateChannelId, sessionId, minterUserId) =>
      noteMissingSeed(stateChannelId, sessionId, minterUserId, undefined, 'unreadable-row'),
  };
}

function scopeOfRow(row: StateRecordRowDto): NameStateScope | null {
  if (row.kind === 'salon') {
    return row.channelId ? { kind: 'salon', channelId: row.channelId.toLowerCase() } : null;
  }
  return { kind: row.kind, workspaceId: row.workspaceId.toLowerCase() };
}

/** One names' row opened, or why not. Never throws: a record that does not open is a plaintext fallback. */
async function openRow(
  deps: StateReaderDeps,
  workspaceId: string,
  row: StateRecordRowDto
): Promise<StateRecordBody | null> {
  const scope = scopeOfRow(row);
  if (!scope) {
    console.warn(`[STATE] a ${row.kind} record of the answer names no place: ignored`);
    return null;
  }
  // THE ROW MUST BE THIS COMMUNITY'S: the answer is the server's word, and a genuine record of
  // another community served here would name this one's rail and be filed under its notes.
  if (
    row.workspaceId.toLowerCase() !== workspaceId.toLowerCase() ||
    (scope.kind !== 'salon' && scope.workspaceId !== workspaceId.toLowerCase())
  ) {
    console.error(
      `[STATE] ACCUSATION: a ${row.kind} record naming community ${row.workspaceId.slice(0, 8)} was served for ${workspaceId.slice(0, 8)}, ignored`
    );
    return null;
  }
  return await openSealedRow(deps, workspaceId, scope, row, {
    askKey: workspaceId,
    label: row.kind,
    // THE CLEAR COLUMN AND THE SIGNED BODY MUST AGREE ON THE ORIGIN: the server's "a mirrored record
    // never replaces an authored one" rests on the column a writer states, the body is what the
    // writer signed. A disagreeing row is a writer lying to the server's guard: refused, accused,
    // the plaintext stays - and NOT NOTED, so a refused row never advances the counter this device
    // holds as the floor.
    agrees: (body) => {
      if (typeof row.originHint === 'string' && row.originHint !== body.origin) {
        console.error(
          `[STATE] ACCUSATION: ${row.kind} record of session ${row.sessionId.slice(0, 8)} states origin ${row.originHint} but signed ${body.origin}: refused`
        );
        return false;
      }
      return true;
    },
  });
}

/** The columns every sealed row carries, the names' and the nicknames' alike. */
export interface SealedRowCore {
  counter: number;
  sessionId: string;
  minterUserId: string;
  nonce: string;
  ciphertext: string;
  signature: string;
}

/** What {@link openSealedRow} needs beyond the row: the ledger key, a label for the logs, two rules. */
export interface OpenSealedRowOptions {
  /** The ask-once ledger key: a community id for the names, a key of its own for the nicknames. */
  askKey: string;
  /** What the row is, for the logs. */
  label: string;
  /** A row minted by an erased account names the erasure marker: the endorsement alone then vouches. */
  erasedMinterMarker?: string;
  /**
   * Checked on the OPENED body, before the session is noted: false refuses the row and it never
   * advances the counter this device holds as a floor. The check logs its own reason.
   */
  agrees?: (body: StateRecordBody) => boolean;
  /**
   * Told, once the record opened, WHO the session's endorsement names as its sender: the account the
   * signature binds, which is not the server's clear minter column (the erased marker has none).
   */
  onVouched?: (endorsedSenderId: string) => void;
}

/**
 * Opens ONE sealed row of `scope` from the seed this device holds, with every check the names' reader
 * made and the nicknames' reader needs the same: the counter never goes backwards, one counter is
 * one session, the session is stored for this text and community, the row's minter is the endorsed
 * one, the record opens. A missing seed is asked for once ({@link claimStateAsk}). Null on any
 * refusal, said here; never throws.
 */
export async function openSealedRow(
  deps: Pick<StateReaderDeps, 'userId' | 'storage' | 'deviceKey' | 'engine' | 'askForSeed'>,
  workspaceId: string,
  scope: StateScope,
  row: SealedRowCore,
  opts: OpenSealedRowOptions
): Promise<StateRecordBody | null> {
  const stateChannelId = stateChannelIdOf(scope);
  const note = notedStateNote(deps.userId, workspaceId, stateChannelId);
  const noted = note?.counter ?? 0;
  if (row.counter < noted) {
    // A device never goes backwards (the server's restored database, a stale replica).
    console.warn(
      `[STATE] ${stateChannelId.slice(0, 20)}: the served counter ${row.counter} is below the noted ${noted}, the record is ignored`
    );
    return null;
  }
  if (note && row.counter === noted && row.sessionId !== note.sessionId) {
    // One counter, two sessions: a fork. No honest writer produces it (the counter is strictly raised).
    console.error(
      `[STATE] ACCUSATION: ${stateChannelId.slice(0, 20)} counter ${row.counter} is served under session ${row.sessionId.slice(0, 8)}, this device opened ${note.sessionId.slice(0, 8)}: ignored`
    );
    return null;
  }
  const session = await deps.storage.getGraineSession(row.sessionId, deps.deviceKey());
  if (!session?.v2) {
    if (claimStateAsk(opts.askKey, row.sessionId)) {
      console.info(
        `[STATE] ${stateChannelId.slice(0, 20)}: the seed of session ${row.sessionId.slice(0, 8)} is not held, asking once`
      );
      deps.askForSeed(stateChannelId, row.sessionId, row.minterUserId);
    } else {
      console.debug(
        `[STATE] ${stateChannelId.slice(0, 20)}: the seed of session ${row.sessionId.slice(0, 8)} is still missing, already asked in this app session`
      );
    }
    return null;
  }
  if (
    session.channelId !== stateChannelId ||
    session.workspaceId.toLowerCase() !== workspaceId.toLowerCase()
  ) {
    console.error(
      `[STATE] ACCUSATION: ${stateChannelId.slice(0, 20)}: session ${row.sessionId.slice(0, 8)} is stored for another text or community, the record is ignored`
    );
    return null;
  }
  const erased =
    opts.erasedMinterMarker !== undefined && row.minterUserId === opts.erasedMinterMarker;
  if (erased) {
    console.info(
      `[STATE] ${stateChannelId.slice(0, 20)}: the minter of this ${opts.label} record was erased, the session's endorsement alone vouches`
    );
  } else if (!stateRecordAuthorMatches(row.minterUserId, session.senderId)) {
    console.warn(
      `[STATE] ${stateChannelId.slice(0, 20)}: the row's minter is not the session's endorsed one, the record is ignored`
    );
    return null;
  }
  try {
    const body = await openStateRecord({
      scope,
      counter: row.counter,
      sessionId: row.sessionId,
      minterUserId: session.senderId,
      seed: fromBase64(session.seedB64),
      signingPublicKey: fromBase64(session.v2.signingPublicKeyB64),
      sealed: { nonce: row.nonce, ciphertext: row.ciphertext, signature: row.signature },
      engine: deps.engine(),
    });
    if (opts.agrees && !opts.agrees(body)) return null;
    opts.onVouched?.(session.senderId);
    noteOpenedStateSession(deps.userId, workspaceId, stateChannelId, {
      counter: row.counter,
      sessionId: row.sessionId,
    });
    return body;
  } catch (e) {
    console.error(
      `[STATE] ${stateChannelId.slice(0, 20)}: the record of session ${row.sessionId.slice(0, 8)} does not open: ${String(e)}`
    );
    return null;
  }
}

/**
 * Reads and opens every current record of a community. Resolves to null when the records could not
 * be read at all (the caller keeps the plaintext); never throws.
 *
 * Ask-once: a row whose seed is missing is handed to `deps.askForSeed` the first time its session is
 * seen in this app session, and again only after it left the answer and came back.
 */
export async function readOpenedState(
  workspaceId: string,
  deps?: StateReaderDeps
): Promise<OpenedCommunityState | null> {
  console.debug(`[STATE] reading the opened state of community ${workspaceId.slice(0, 8)}`);
  let d: StateReaderDeps;
  let answer: StateRecordsAnswer;
  try {
    if (!deps && !isGraineReady()) {
      console.debug('[STATE] no Graine runtime yet: the names stay the plaintext');
      return null;
    }
    d = deps ?? defaultStateReaderDeps();
    answer = await d.api.getStateRecords(workspaceId);
    if (!Array.isArray(answer?.records) || !answer.plainRevs) {
      throw new Error('the answer carries no records list or no plaintext revisions');
    }
  } catch (e) {
    console.warn(
      `[STATE] the state records could not be read, the names stay the plaintext: ${String(e)}`
    );
    return null;
  }
  return await openAnswer(d, workspaceId, answer);
}

/**
 * Opens the rows of an answer the CALLER already holds (and decides on): no second fetch, so what a
 * decision reads is exactly the rows it was made from. Null without a Graine runtime (and no `deps`).
 */
export async function openedFromAnswer(
  workspaceId: string,
  answer: StateRecordsAnswer,
  deps?: StateReaderDeps
): Promise<OpenedCommunityState | null> {
  if (!deps && !isGraineReady()) {
    console.debug('[STATE] no Graine runtime yet: no record is opened');
    return null;
  }
  return await openAnswer(deps ?? defaultStateReaderDeps(), workspaceId, answer);
}

async function openAnswer(
  d: StateReaderDeps,
  workspaceId: string,
  answer: StateRecordsAnswer
): Promise<OpenedCommunityState> {
  pruneStateAsks(workspaceId, new Set(answer.records.map((r) => r.sessionId)));
  const state: OpenedCommunityState = {
    community: null,
    roles: null,
    salons: new Map(),
    plainRevs: answer.plainRevs,
  };
  for (const row of answer.records) {
    let body: StateRecordBody | null = null;
    try {
      body = await openRow(d, workspaceId, row);
    } catch (e) {
      console.error(
        `[STATE] a record of community ${workspaceId.slice(0, 8)} failed to read: ${String(e)}`
      );
    }
    if (!body) continue;
    const c = body.content;
    if (c.kind === 'community' && row.kind === 'community') {
      state.community = { name: c.name, slug: c.slug, basedOnPlainRev: body.basedOnPlainRev };
    } else if (c.kind === 'roles' && row.kind === 'roles') {
      state.roles = { labels: c.labels, basedOnPlainRev: body.basedOnPlainRev };
    } else if (c.kind === 'salon' && row.kind === 'salon' && row.channelId) {
      state.salons.set(row.channelId.toLowerCase(), {
        name: c.name,
        basedOnPlainRev: body.basedOnPlainRev,
      });
    }
  }
  console.info(
    `[STATE] community ${workspaceId.slice(0, 8)}: ${answer.records.length} record(s) served, ${
      (state.community ? 1 : 0) + (state.roles ? 1 : 0) + state.salons.size
    } opened`
  );
  return state;
}

/** The counter of the tombstone (an erased record, counter only) the answer serves for the scope, or null. */
export function tombstoneCounterOf(
  answer: StateRecordsAnswer,
  scope: NameStateScope
): number | null {
  const found = (answer.erasedScopes ?? []).find((t) =>
    scope.kind === 'salon'
      ? t.kind === 'salon' && t.channelId?.toLowerCase() === scope.channelId
      : t.kind === scope.kind
  );
  return found && Number.isSafeInteger(found.counter) ? found.counter : null;
}

/**
 * Whether a scope with NO served record is honestly empty: nothing was ever noted on this device, or
 * the answer serves a tombstone whose counter is not BELOW the counter this device noted (a tombstone
 * under what it opened is a provable lie). Otherwise the server hides a row it once served. Pure.
 */
export function emptyScopeIsHonest(tombstone: number | null, notedCounter: number): boolean {
  if (notedCounter <= 0) return true;
  return tombstone !== null && tombstone >= notedCounter;
}

/**
 * The `basedOnPlainRev` the SIGNED body of a scope's record carries, from what this device opened,
 * or null when that record was not opened (absent, seed missing, refused). The served column is the
 * server's word and can be lowered; this one is the writer's, so a decision about a record that must
 * not be steerable by the server reads it (owner, 2026-12-30). Pure.
 */
export function signedRevisionOf(
  opened: OpenedCommunityState | null,
  scope: NameStateScope
): number | null {
  if (!opened) return null;
  const value =
    scope.kind === 'community'
      ? opened.community?.basedOnPlainRev
      : scope.kind === 'roles'
        ? opened.roles?.basedOnPlainRev
        : opened.salons.get(scope.channelId.toLowerCase())?.basedOnPlainRev;
  return typeof value === 'number' ? value : null;
}

/** The behind-plaintext verdicts already said, by revision pair: a line per fact, not per listing. */
const saidBehind = new Set<string>();

/**
 * The name a list shows: the opened record's, unless the plaintext is NEWER (the record mirrors a
 * plaintext revision behind the server's: an old client renamed after the record was written) or
 * there is no record (a missing seed, a record that did not open, a server that serves none).
 *
 * `plainRev` is the revision of the plaintext the list holds. A revision the server did not report
 * cannot prove the record current, so the plaintext stays.
 */
export function listedName(
  plaintext: string,
  opened: OpenedName | undefined | null,
  plainRev: number | undefined
): string {
  if (!opened) return plaintext;
  if (plainRev === undefined) {
    console.warn('[STATE] no plaintext revision reported: the plaintext name stays the authority');
    return plaintext;
  }
  if (opened.basedOnPlainRev < plainRev) {
    const said = `${opened.basedOnPlainRev}<${plainRev}`;
    if (!saidBehind.has(said)) {
      saidBehind.add(said);
      console.info(
        `[STATE] a record mirrors plaintext revision ${opened.basedOnPlainRev}, the server is at ${plainRev}: the plaintext name wins`
      );
    }
    return plaintext;
  }
  return opened.name;
}

/** {@link listedName} for a role label list: each role resolved on its own against the roles revision. */
export function listedRoleLabels<T extends { id: string; displayLabel?: string | null }>(
  roles: readonly T[],
  state: OpenedCommunityState | null
): T[] {
  const opened = state?.roles;
  if (!opened) return roles.map((r) => r);
  return roles.map((role) => {
    const label = opened.labels[role.id];
    if (label === undefined) return role;
    const plain = role.displayLabel ?? '';
    const chosen = listedName(
      plain,
      { name: label, basedOnPlainRev: opened.basedOnPlainRev },
      state.plainRevs.roles
    );
    return chosen === plain ? role : { ...role, displayLabel: chosen };
  });
}

/** What a list holds before the records are applied. */
export interface ListedNamesInput {
  workspaceName: string;
  /** Salons by id (no `channel_` prefix), with the plaintext name the listing gave. */
  salons: readonly { id: string; name: string }[];
}

/** What differs after the records are applied: only the names that CHANGE are listed. */
export interface ListedNamesChange {
  workspaceName: string | null;
  salons: Map<string, string>;
}

/**
 * Applies {@link listedName} to a community's listing: the community name and each salon's. Pure;
 * the caller writes the changes through its own guarded setters (a name heard live after the
 * listing was asked stays).
 */
export function resolveListedNames(
  state: OpenedCommunityState,
  input: ListedNamesInput
): ListedNamesChange {
  const workspaceName = listedName(input.workspaceName, state.community, state.plainRevs.community);
  const salons = new Map<string, string>();
  for (const salon of input.salons) {
    const id = salon.id.toLowerCase();
    const chosen = listedName(salon.name, state.salons.get(id), state.plainRevs.salons[id]);
    if (chosen !== salon.name) salons.set(salon.id, chosen);
  }
  return { workspaceName: workspaceName === input.workspaceName ? null : workspaceName, salons };
}
