/**
 * The referents' routes (`/api/vss/`), signed in. The account says whose phones ask; what they may read
 * is decided by the signed chain and each dossier's own log, which this phone judges again
 * (`native.ts`). The chain itself is read on the public route, as every depositor reads it.
 */
import type { LifeWeeks } from '../lifecycle';
import { apiFetch, type ApiFetchOptions } from '$lib/utils/apiFetch';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { socialUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { currentUserId } from '$lib/stores/user';

/** A scheme this account serves, or one waiting for its root to sign the first entry. */
export interface MyScheme {
  id: string;
  name: string;
  /** The administrator who created it. */
  creator: string;
  demonstration: boolean;
  /** False until the root signed the first entry. */
  opened: boolean;
}

/** A dossier this account's phones read. */
export interface DossierRow {
  id: string;
  length: number;
  /** The ISO week of its last entry: no finer time is kept. */
  week: string;
  /** Where the server's columns say it stands: it only draws a badge, the phone judges the log. */
  state?: 'received' | 'taken' | 'closed' | 'withdrawn';
}

/** What an administrator gives to create a scheme. */
export interface NewScheme {
  name: string;
  /** The salaried referent's account: the root, who signs the first entry. */
  root: string;
  demonstration: boolean;
}

function base(): string {
  const origin = socialUrl();
  return origin ? `${origin}/api/vss` : '/api/vss';
}

async function json<T>(path: string, init?: ApiFetchOptions): Promise<T> {
  const res = await apiFetch(`${base()}/${path}`, init);
  if (!res.ok) throw await refusalFromResponse(res, 'The reporting scheme refused');
  return res.json();
}

const post = (body: unknown): ApiFetchOptions => ({ method: 'POST', body: JSON.stringify(body) });

/**
 * The account the Menu last learned HOLDS a referent seat, for the app session. Only a TRUE is kept: a
 * stale true is harmless (the space itself refuses a removed referent), while a remembered false would
 * hide the entry for days if the root appoints this account from another phone, and the entry is the
 * only way to a fresh list. So a non-referent asks the server on each Menu open. Keyed by account, so a
 * sign-out and a different account never read the other's answer.
 */
let seatAccount: string | null = null;

/** Bumped wherever a seat can change: an answer that was asked before it is stale and is dropped. */
let seatGeneration = 0;

/** Stores an answer asked under `generation` for `account`, unless a seat changed since it was asked. */
function rememberSeat(account: string | null, generation: number, seat: boolean): void {
  if (generation !== seatGeneration) {
    Log.d('VSS', 'seat check: a seat changed while asking, the answer is not kept');
    return;
  }
  seatAccount = seat ? account : null;
}

/** Forgets the memo and drops the answers in flight: called wherever a seat can change. */
function forgetSeat(): void {
  seatGeneration += 1;
  seatAccount = null;
}

/** The schemes this account serves, asked FRESH (the referents' pages); the seat memo is refreshed from it. */
export async function listMySchemes(): Promise<MyScheme[]> {
  Log.d('VSS', 'listing the schemes this account serves');
  const account = currentUserId();
  const generation = seatGeneration;
  const list = await json<MyScheme[]>('dispositifs');
  rememberSeat(account, generation, list.length > 0);
  return list;
}

/**
 * Whether this account serves at least one scheme, for the Menu. A TRUE is remembered for the session
 * (until a call that changes a seat, {@link forgetSeat}); a false is never served from memory.
 */
export async function hasReferentSeat(): Promise<boolean> {
  const account = currentUserId();
  if (seatAccount !== null && seatAccount === account) {
    Log.d('VSS', 'seat check: answered from the session memo');
    return true;
  }
  Log.d('VSS', 'seat check: asking the server');
  const generation = seatGeneration;
  const list = await json<MyScheme[]>('dispositifs');
  rememberSeat(account, generation, list.length > 0);
  return list.length > 0;
}

/** An administrator creates a scheme; its root then signs the first entry from their phone. */
export function createScheme(scheme: NewScheme): Promise<{ id: string }> {
  Log.d('VSS', 'creating a scheme');
  forgetSeat();
  return json('dispositifs', post(scheme));
}

/** Appends to the referent chain; `document` with a `publish-form` alone. */
export function appendTeamEntry(
  id: string,
  entry: string,
  document?: string
): Promise<{ length: number }> {
  Log.d('VSS', 'appending to a referent chain');
  forgetSeat();
  return json(`dispositifs/${encodeURIComponent(id)}/chain`, post({ entry, document }));
}

/** The dossiers this account's phones hold the key of. */
export function listDossiers(id: string): Promise<DossierRow[]> {
  Log.d('VSS', 'listing dossiers');
  return json(`dispositifs/${encodeURIComponent(id)}/dossiers`);
}

/** The most ids the server lists or accepts at once: a device pages through the rest. */
export const DESTROYED_PAGE = 256;

/** A dossier to forget, with the generation of the notice it was listed under (what a confirmation names). */
export interface Forgotten {
  id: string;
  generation: string;
}

/**
 * The dossiers of a scheme this device must forget (destroyed, or removed from its readers), one page: the
 * ids the server NAMES, each with the generation it was listed under.
 */
export async function listDestroyed(id: string, device: string, after = ''): Promise<Forgotten[]> {
  Log.d('VSS', 'listing the dossiers to forget');
  const cursor = after ? `&after=${encodeURIComponent(after)}` : '';
  const { destroyed } = await json<{ destroyed: Forgotten[] }>(
    `dispositifs/${encodeURIComponent(id)}/destroyed?device=${encodeURIComponent(device)}${cursor}`
  );
  return destroyed;
}

/**
 * This device confirms what it was listed. The server answers WHICH of them it really settled (a notice
 * written after the list is untouched): only those may be dropped.
 */
export async function ackDestroyed(
  id: string,
  device: string,
  dossiers: Forgotten[]
): Promise<string[]> {
  Log.d('VSS', 'confirming forgotten dossiers');
  const { confirmed } = await json<{ confirmed: string[] }>(
    `dispositifs/${encodeURIComponent(id)}/destroyed/ack`,
    post({ device, dossiers })
  );
  return confirmed;
}

/** A whole log, page after page, and the last page's other fields. */
async function readPages<P extends { entries: string[]; length: number }>(
  path: string
): Promise<{ last: P; entries: string[] }> {
  const entries: string[] = [];
  for (;;) {
    const page = await json<P>(`${path}?from=${entries.length}`);
    entries.push(...page.entries);
    // An empty page ends it too: a server naming a length it never serves would hold us here.
    if (page.entries.length === 0 || entries.length >= page.length) return { last: page, entries };
  }
}

/**
 * Whether THIS device still reads a dossier, asked of the server alone (a read answers for any device of
 * the account). Resolves when it does; throws the refusal otherwise: 404, or 410 'destroyed' when the
 * device still owes the confirmation of a destroyed one.
 */
export async function probeReader(id: string, dossier: string, device: string): Promise<void> {
  Log.d('VSS', 'probing whether this device still reads a dossier');
  await json(
    `dispositifs/${encodeURIComponent(id)}/dossiers/${encodeURIComponent(dossier)}/reader?device=${encodeURIComponent(device)}`
  );
}

/** A whole dossier log, page after page. */
export async function readDossier(dossier: string): Promise<{
  dispositif: string;
  entries: string[];
  life: LifeWeeks | null;
  filedRetentionYears: number | null;
}> {
  const { last, entries } = await readPages<{
    dispositif: string;
    entries: string[];
    length: number;
    life?: LifeWeeks;
    filedRetentionYears?: number;
  }>(`dossiers/${encodeURIComponent(dossier)}/entries`);
  return {
    dispositif: last.dispositif,
    entries,
    life: last.life ?? null,
    filedRetentionYears: last.filedRetentionYears ?? null,
  };
}

/**
 * The name of the account a signed report of this dossier names, null when none is left. Served
 * under `/api/vss/`, which keeps no access line (`identity.ts`, `signerNameOf`).
 */
export async function readSignerName(dossier: string, signer: string): Promise<string | null> {
  Log.d('VSS', 'reading the name a report names');
  const { name } = await json<{ name: string | null }>(
    `dossiers/${encodeURIComponent(dossier)}/names/${encodeURIComponent(signer)}`
  );
  return name;
}

/** A dossier's whole notes log, page after page: the referents' routes alone serve it. */
export async function readNotes(dossier: string): Promise<{ entries: string[] }> {
  Log.d('VSS', 'reading the notes of a dossier');
  const { entries } = await readPages(`dossiers/${encodeURIComponent(dossier)}/notes`);
  return { entries };
}

/** Writes in a dossier's notes. */
export function appendNoteEntry(dossier: string, entry: string): Promise<{ length: number }> {
  Log.d('VSS', 'writing in the notes of a dossier');
  return json(`dossiers/${encodeURIComponent(dossier)}/notes`, post({ entry }));
}

/** Hands back to a restored server the notes it lost, in order. */
export function restoreNoteEntries(
  dossier: string,
  entries: string[]
): Promise<{ length: number }> {
  Log.d('VSS', 'handing back lost notes');
  return json(`dossiers/${encodeURIComponent(dossier)}/notes/restore`, post({ entries }));
}

/** Hands back to a restored server the chain entries it lost, in order. */
export function restoreTeamEntries(id: string, entries: string[]): Promise<{ length: number }> {
  forgetSeat();
  Log.d('VSS', 'handing back lost chain entries');
  return json(`dispositifs/${encodeURIComponent(id)}/chain/restore`, post({ entries }));
}

/** Hands back to a restored server the entries of a dossier it lost, in order. */
export function restoreDossierEntries(
  dossier: string,
  entries: string[]
): Promise<{ length: number }> {
  Log.d('VSS', 'handing back lost dossier entries');
  return json(`dossiers/${encodeURIComponent(dossier)}/restore`, post({ entries }));
}

/** Writes in a dossier. */
export function appendDossierEntry(dossier: string, entry: string): Promise<{ length: number }> {
  Log.d('VSS', 'writing in a dossier');
  return json(`dossiers/${encodeURIComponent(dossier)}/entries`, post({ entry }));
}

/** The chunks the server holds of each file of a dossier (`attachments.ts`). */
export function readBlobs(
  dossier: string
): Promise<{ blob: string; count: number; held: number[] }[]> {
  return json(`dossiers/${encodeURIComponent(dossier)}/blobs`);
}

/** One chunk of a file of a dossier, as base64. */
export async function readBlobChunk(dossier: string, blob: string, index: number): Promise<string> {
  const answer: { data: string } = await json(
    `dossiers/${encodeURIComponent(dossier)}/blobs/${encodeURIComponent(blob)}/${index}`
  );
  return answer.data;
}
