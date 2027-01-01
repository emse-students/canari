/**
 * THE REFERENTS' SPACE: the unlocked phone, a scheme's team, and its dossiers.
 *
 * - The space opens behind the biometric sheet at EVERY entry and closes when it is left or when the
 *   app goes to the background (docs/wiki/vss-reporting.md, "Referents' side"). Closing drops the key
 *   from the native side.
 * - Nothing counts until it is read back from the signed log: an act is sent, the log read again, and
 *   the screen draws what the log says.
 * - A writer that loses the race reads again and decides again (`#append`): each turn but the last is
 *   caused by somebody else's entry, so it ends when they stop. A lost answer keeps the SAME bytes, and
 *   sending them again is safe: the server keeps an entry once.
 * - Opening a scheme does the work its logs owe from this phone: a new key where somebody left, the
 *   keys a newcomer lacks, a seal reported faulty. The handover is that walk, and it resumes after an
 *   interruption because what is owed is read from the logs, never remembered.
 */
import { SvelteMap } from 'svelte/reactivity';
import { currentUserId } from '$lib/stores/userState.svelte';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { readScheme } from '../anonymousApi';
import {
  decodeMessage,
  decodeReport,
  encodeCheck,
  encodeMessage,
  type IdentityCheck,
  type Report,
} from '../content';
import { readSignedDocument, type SchemeDocument } from '../document';
import { dispositifHex, dispositifUuid, VssError } from '../engine';
import { lifeLines, onlyMessages, type LifeWeeks } from '../lifecycle';
import { talkOf, type TalkLine } from '../ownDossier.svelte';
import { recordFirstSight } from './identity';
import {
  appendDossierEntry,
  appendTeamEntry,
  appendNoteEntry,
  ackDestroyed,
  DESTROYED_PAGE,
  listDestroyed,
  listDossiers,
  probeReader,
  readDossier,
  readNotes,
  restoreDossierEntries,
  restoreNoteEntries,
  restoreTeamEntries,
  type DossierRow,
  type Forgotten,
} from './api';
import {
  cardOf,
  dropDossiers,
  forget,
  forgetScheme,
  heldSchemes,
  forgetLedger,
  lock,
  syncDossier,
  syncNotes,
  syncTeam,
  unlock,
  writeDossierAct,
  writeNotesAct,
  writeTeamAct,
  type DossierAct,
  type DossierView,
  type NotesView,
  type OwedView,
  type TeamAct,
  type TeamView,
  type UnlockPrompt,
} from './native';

/** Whether a failed send may have reached the server: its answer was lost, or it broke down there. */
function mayHaveLanded(e: unknown): boolean {
  return (
    isTransportFailure(e) || (e instanceof ApiRefusalError && (e.status >= 500 || e.status === 408))
  );
}

/**
 * An act whose answer was lost, kept WHOLE: the act decided, the bytes sent, and the document that
 * travels with a `publish-form`. Its bytes are sent again before anything else, and the act is decided
 * again only if somebody else took its place in the log.
 */
export interface Pending<A> {
  readonly act: A;
  readonly entry: string;
  readonly document?: string;
}

/** How one log is written: by whom it is judged, and what proves an entry is in it. */
interface Writer<A> {
  /** Changes whenever the logs this entry is judged on move (a dossier's quotes the chain too). */
  progress: () => string;
  /** Whether the log as last read holds `entry`. */
  holds: (entry: string) => boolean;
  write: (act: A) => Promise<string>;
  send: (entry: string, document?: string) => Promise<unknown>;
  reread: () => Promise<void>;
}

/**
 * Sends `job` (its bytes when a lost answer left some, else what its act decides), then reads the log
 * again. **IT ENDS ON THE ENTRY BEING IN THE LOG, never on the log growing**: a yes with the entry
 * missing is `dropped`, and a refusal is decided again only when the log holds somebody else's new
 * entry and not this one - so a retry that lost its place writes the act again instead of dropping it.
 */
async function append<A>(io: Writer<A>, job: { act: A; entry?: string; document?: string }) {
  let entry = job.entry ?? null;
  for (;;) {
    entry ??= await io.write(job.act);
    const pending: Pending<A> = { act: job.act, entry, document: job.document };
    const before = io.progress();
    try {
      await io.send(entry, job.document);
    } catch (e) {
      if (mayHaveLanded(e)) throw new InDoubt(pending, e);
      if (!(e instanceof ApiRefusalError)) throw e;
      await readBack(io, pending);
      // Sent before an answer was lost, and kept: the refusal is of a second copy.
      if (io.holds(entry)) return;
      if (io.progress() === before) throw e;
      Log.d('VSS', 'somebody wrote first: deciding again on the new state');
      entry = null;
      continue;
    }
    await readBack(io, pending);
    if (!io.holds(entry)) throw new VssError('dropped');
    return;
  }
}

/**
 * Reads the log back once `pending` may be in it. Whatever stops the read - the network, or this
 * phone refusing what the server serves - leaves the entry unsettled: it is kept, and the cause told
 * as it is ({@link InDoubt.cause}), never as a lost answer it was not.
 */
async function readBack<A>(io: Writer<A>, pending: Pending<A>): Promise<void> {
  try {
    await io.reread();
  } catch (e) {
    throw new InDoubt(pending, e);
  }
}

/**
 * Whether a failure settles an act for good: the server refused it, it would be void, or the server
 * said yes and dropped it. Anything else (a closed space, a dismissed sheet) leaves it to retry.
 */
export function settles(e: unknown): boolean {
  return (
    e instanceof ApiRefusalError ||
    (e instanceof VssError && (e.code === 'would-be-void' || e.code === 'dropped'))
  );
}

/**
 * Hands back what a restored server lost, ONCE per read: the read after it must find nothing missing,
 * and a server that keeps losing is told on the screen (`lost`), never fed in a loop.
 *
 * @returns whether the entries were handed back, so the log must be read again.
 */
async function handBack(lost: string[], restore: (entries: string[]) => Promise<unknown>) {
  if (lost.length === 0) return false;
  try {
    // In order and in pages the server's body takes: each page continues the log the last one left.
    for (const page of handBackPages(lost)) await restore(page);
    return true;
  } catch (e) {
    // Not an outage to shrug at: what the server lost stays lost until the next read hands it back.
    Log.w('VSS', `the lost entries were not handed back: ${String(e)}`);
    return false;
  }
}

/** Entries per hand-back request (`ArrayMaxSize` of `RestoreEntriesDto`). */
const HAND_BACK_ENTRIES = 256;
/** Base64 characters per hand-back request: well under the body the referents' location takes. */
const HAND_BACK_CHARS = 4 * 1024 * 1024;

/** `lost`, in order, cut into pages of at most {@link HAND_BACK_ENTRIES} and {@link HAND_BACK_CHARS}. */
export function handBackPages(lost: string[]): string[][] {
  const pages: string[][] = [];
  let page: string[] = [];
  let chars = 0;
  for (const entry of lost) {
    if (
      page.length > 0 &&
      (page.length === HAND_BACK_ENTRIES || chars + entry.length > HAND_BACK_CHARS)
    ) {
      pages.push(page);
      page = [];
      chars = 0;
    }
    page.push(entry);
    chars += entry.length;
  }
  if (page.length > 0) pages.push(page);
  return pages;
}

/** A send whose answer was lost: the same bytes are sent again, never new ones. */
export class InDoubt<A = unknown> extends Error {
  constructor(
    readonly pending: Pending<A>,
    readonly cause: unknown
  ) {
    super('reporting scheme: an entry is in doubt');
    this.name = 'InDoubt';
  }
}

/**
 * Runs one act through `append`, keeping a lost answer on `slot`. **ONE ACT AT A TIME**: while an
 * answer is in doubt nothing new is written - the doubt is settled first, by sending its bytes again.
 */
async function settle<A>(
  slot: { pending: Pending<A> | null },
  io: Writer<A>,
  act: A | null,
  document?: string
): Promise<void> {
  const held = slot.pending;
  if (act !== null && held !== null) throw new InDoubt(held, null);
  const job = act === null ? held : { act, document };
  if (job === null) return;
  try {
    await append(io, job);
    slot.pending = null;
  } catch (e) {
    if (e instanceof InDoubt) slot.pending = e.pending as Pending<A>;
    else if (settles(e)) slot.pending = null;
    throw e;
  }
}

/**
 * The acts in doubt, by scheme and by dossier. Kept beyond the page that wrote them: leaving and coming
 * back must send the SAME bytes again, never a message encrypted anew that could land twice.
 */
const inDoubtTeams = new SvelteMap<string, Pending<TeamAct>>();
const inDoubtDossiers = new SvelteMap<string, Pending<DossierAct>>();
const inDoubtNotes = new SvelteMap<string, Pending<DossierAct>>();

/** What a log owes from this phone next, in the order the handover does it; null when nothing. */
function owedAct(view: OwedView): DossierAct | null {
  if (view.needsRekey) return { kind: 'rekey' };
  if (view.untoldFaults.length > 0) return { kind: 'seal-fault', generation: view.untoldFaults[0] };
  if (view.admissions.length > 0) return { kind: 'admit', device: view.admissions[0].device };
  return null;
}

/**
 * Does what a log owes from this phone: a new key where a reader left, the keys each newcomer lacks,
 * the seals that do not open told. Read from the log at each step (`view`), so an interrupted walk
 * resumes where it stopped. Returns how many entries it wrote.
 *
 * Each entry it writes is IN the log when `write` returns. If the log then still owes the very act
 * just written, writing it again would loop for as long as the server pads the log: it stops, and
 * the walk counts the log as still owing.
 */
async function keepUp(
  view: () => OwedView | null,
  write: (act: DossierAct) => Promise<void>
): Promise<number> {
  let written = 0;
  let last: string | null = null;
  for (;;) {
    const now = view();
    const next = now === null ? null : owedAct(now);
    if (next === null) return written;
    const key = JSON.stringify(next);
    if (key === last) throw new VssError('stuck');
    last = key;
    Log.d('VSS', `upkeep: ${next.kind}`);
    await write(next);
    written += 1;
  }
}

/** The server's word that a scheme is of the classical format: dead, and to be forgotten here. */
function isRetiredScheme(e: unknown): boolean {
  return e instanceof ApiRefusalError && e.status === 410 && e.code === 'retired-scheme';
}

/** Wipes what this phone holds of a retired scheme. A failure is logged: the next visit asks again. */
async function forgetRetired(dispositif: string): Promise<void> {
  const account = referentSession.account;
  if (account === null || currentUserId() !== account) {
    Log.w('VSS', 'not forgetting a retired scheme: the open space is not the signed-in account');
    return;
  }
  try {
    await forgetScheme(account, dispositif);
    Log.d('VSS', 'a retired scheme was forgotten');
  } catch (e) {
    Log.w('VSS', `could not forget a retired scheme: ${String(e)}`);
  }
}

/**
 * Asks about every scheme this phone holds something of and the account no longer lists (the server
 * lists no retired one). ONLY the 410 `retired-scheme` answer wipes: a scheme absent for any other
 * reason (a referent removed, a restored server) is left as it is.
 */
export async function forgetRetiredSchemes(listed: string[]): Promise<void> {
  const account = referentSession.account;
  if (account === null) return;
  try {
    const known = listed.map(dispositifHex);
    for (const held of await heldSchemes(account)) {
      if (known.includes(held)) continue;
      try {
        await readScheme(dispositifUuid(held));
      } catch (e) {
        if (isRetiredScheme(e)) await forgetRetired(held);
        else Log.d('VSS', `an unlisted scheme is kept: ${String(e)}`);
      }
    }
  } catch (e) {
    Log.w('VSS', `could not look for retired schemes: ${String(e)}`);
  }
}

/** Where a doubt is kept: per account, since its bytes are signed by that account's device. */
function doubtKey(id: string): string {
  return `${referentSession.account ?? ''}:${id}`;
}

// ---------------------------------------------------------------------------------------------------
// The unlocked phone.
// ---------------------------------------------------------------------------------------------------

/** Whether the space is open on this phone. */
class ReferentSession {
  /** The account the open space belongs to, null while it is closed. */
  account = $state<string | null>(null);
  device = $state<string | null>(null);
  /** The first visit minted this phone's key. */
  created = $state(false);

  get isOpen(): boolean {
    return this.account !== null;
  }

  /** Reads the key behind the biometric sheet, or mints it on the first visit. */
  async open(account: string, prompt: UnlockPrompt): Promise<void> {
    Log.d('VSS', 'opening the referents space');
    const opened = await unlock(account, prompt);
    this.account = account;
    this.device = opened.device;
    this.created = opened.created;
  }

  /** Drops the key from the native side. Asked again at the next entry. */
  async close(): Promise<void> {
    if (!this.isOpen) return;
    Log.d('VSS', 'closing the referents space');
    this.account = null;
    this.device = null;
    await lock();
  }

  /** Wipes this phone's VSS data: the role ended, or the referent asked. */
  async wipe(account: string): Promise<void> {
    Log.d('VSS', 'wiping this phone of its referent data');
    this.account = null;
    this.device = null;
    // Entries signed by the device being wiped: nothing may send them once its key is gone.
    inDoubtTeams.clear();
    inDoubtDossiers.clear();
    inDoubtNotes.clear();
    await forget(account);
  }
}

export const referentSession = new ReferentSession();

// ---------------------------------------------------------------------------------------------------
// A scheme's team.
// ---------------------------------------------------------------------------------------------------

/** A scheme's team as this phone judges it, and its acts. */
export class Team {
  view = $state.raw<TeamView | null>(null);
  /** The document published last, checked against the chain; null before the first. */
  document = $state.raw<SchemeDocument | null>(null);
  /** The server lost entries this phone holds. */
  lost = $state(false);
  /** An act whose answer was lost: nothing else is written until it is settled. */
  get pending(): Pending<TeamAct> | null {
    return inDoubtTeams.get(doubtKey(this.id)) ?? null;
  }
  set pending(held: Pending<TeamAct> | null) {
    if (held) inDoubtTeams.set(doubtKey(this.id), held);
    else inDoubtTeams.delete(doubtKey(this.id));
  }
  /** The chain as the server last served it: what proves an entry was kept. */
  #served: string[] = [];

  constructor(readonly id: string) {}

  get hex(): string {
    return dispositifHex(this.id);
  }

  /** The chain as the server last served it, for the fingerprint shown to the root. */
  get served(): readonly string[] {
    return this.#served;
  }

  /** Whether this phone is in post now. */
  get inPost(): boolean {
    return this.view?.me.account !== null && this.view?.me.account !== undefined;
  }

  /**
   * Reads the chain and the document again, judged on this phone. Entries a restored server lost are
   * handed back first, once (`handingBack`).
   */
  async sync(handingBack = true): Promise<void> {
    const served = await readScheme(this.id).catch(async (e) => {
      if (isRetiredScheme(e)) await forgetRetired(this.hex);
      throw e;
    });
    const synced = await syncTeam(this.hex, served.chain);
    if (synced.giveBack.length > 0) {
      Log.d('VSS', `the server lost ${synced.giveBack.length} chain entries`);
      if (handingBack && (await handBack(synced.giveBack, (e) => restoreTeamEntries(this.id, e)))) {
        return this.sync(false);
      }
    }
    this.#served = served.chain;
    this.lost = synced.giveBack.length > 0;
    this.view = synced.view;
    this.document =
      synced.view.form && served.document !== null
        ? await readSignedDocument(served.document, synced.view.form)
        : null;
  }

  /** Whether the chain as last served holds `entry`. */
  holds(entry: string): boolean {
    return this.#served.includes(entry);
  }

  /**
   * Signs and sends an act; `document` with a `publish-form` alone, kept with its entry.
   *
   * @throws InDoubt while an earlier act is in doubt: it is settled first ({@link Team.retry}).
   */
  act(act: TeamAct, document?: string): Promise<void> {
    return settle(this, this.#writer(), act, document);
  }

  /** Sends again the act whose answer was lost, its document with it. */
  retry(): Promise<void> {
    return settle(this, this.#writer(), null);
  }

  #writer(): Writer<TeamAct> {
    return {
      progress: () => String(this.view?.length ?? 0),
      holds: (entry) => this.holds(entry),
      write: (act) => writeTeamAct(this.hex, act),
      send: (entry, document) => appendTeamEntry(this.id, entry, document),
      reread: () => this.sync(),
    };
  }

  /** What this phone shows a newcomer to add it, for this scheme. */
  card(): Promise<string> {
    return cardOf(this.hex);
  }
}

// ---------------------------------------------------------------------------------------------------
// Dossiers.
// ---------------------------------------------------------------------------------------------------

/** One dossier open on the screen. */
export class OpenDossier {
  view = $state.raw<DossierView | null>(null);
  report = $state.raw<Report | null>(null);
  talk = $state.raw<TalkLine[]>([]);
  /** The retention the dossier was filed under: what a closure keeps at least (null until read). */
  filedYears = $state.raw<number | null>(null);
  /** The weeks the server keeps, only to draw a date. */
  weeks = $state.raw<LifeWeeks | null>(null);
  lost = $state(false);
  /** An entry whose answer was lost: nothing else is written until it is settled. */
  get pending(): Pending<DossierAct> | null {
    return inDoubtDossiers.get(doubtKey(this.id)) ?? null;
  }
  set pending(held: Pending<DossierAct> | null) {
    if (held) inDoubtDossiers.set(doubtKey(this.id), held);
    else inDoubtDossiers.delete(doubtKey(this.id));
  }
  /** The log as the server last served it: what proves an entry was kept. */
  #served: string[] = [];

  constructor(
    readonly team: Team,
    readonly id: string
  ) {}

  /**
   * Reads the log again, judged on this phone with its keys. The chain is read first; entries a
   * restored server lost are handed back, once (`handingBack`).
   */
  async sync(handingBack = true): Promise<void> {
    const served = await readDossier(this.id).catch(async (e) => {
      // Only the server's positive word destroys: a 410 says the sweep destroyed it. A 404 (a restored
      // server loses rows too), a transport failure or a 5xx say nothing, and nothing is deleted.
      if (e instanceof ApiRefusalError && e.status === 410 && e.code === 'destroyed') {
        Log.d('VSS', 'a dossier was destroyed on the server');
        await forgetNamedDestroyed(this.team);
      }
      if (isRetiredScheme(e)) await forgetRetired(this.team.hex);
      throw e;
    });
    let synced;
    try {
      synced = await syncDossier(this.team.hex, this.id, served.entries);
    } catch (e) {
      if (!(e instanceof VssError) || e.code !== 'chain-behind') throw e;
      await this.team.sync();
      synced = await syncDossier(this.team.hex, this.id, served.entries);
    }
    if (synced.giveBack.length > 0) {
      Log.d('VSS', `the server lost ${synced.giveBack.length} dossier entries`);
      if (
        handingBack &&
        (await handBack(synced.giveBack, (e) => restoreDossierEntries(this.id, e)))
      ) {
        return this.sync(false);
      }
    }
    this.#served = served.entries;
    this.weeks = served.life ?? null;
    this.filedYears = served.filedRetentionYears;
    this.lost = synced.giveBack.length > 0;
    this.#draw(synced.view);
  }

  #draw(view: DossierView): void {
    this.view = view;
    const [report, ...rest] = view.texts;
    this.report = report?.text ? decodeReport(report.text) : null;
    this.talk = [
      ...talkOf(onlyMessages(rest)),
      ...view.arrivals.map((arrival): TalkLine => ({ kind: 'arrival', ...arrival })),
      ...lifeLines(view.case, rest),
    ].sort((a, b) => a.seq - b.seq);
  }

  #write(act: DossierAct | null): Promise<void> {
    return settle(
      this,
      {
        // The server refuses an entry quoting a chain shorter than its own: a colleague's act on the
        // team moves this log's judge as surely as an entry in the log itself.
        progress: () => `${this.team.view?.length ?? 0}:${this.view?.length ?? 0}`,
        holds: (entry) => this.#served.includes(entry),
        write: (next) => writeDossierAct(this.team.hex, this.id, next),
        send: (entry) => appendDossierEntry(this.id, entry),
        reread: async () => {
          await this.team.sync();
          await this.sync();
        },
      },
      act
    );
  }

  /**
   * Writes a message to the depositor and the other readers. A new key goes first when owed.
   *
   * @throws InDoubt while an earlier entry is in doubt: it is settled first ({@link OpenDossier.retry}).
   */
  async send(text: string): Promise<void> {
    if (this.pending !== null) throw new InDoubt(this.pending, null);
    await this.upkeep();
    await this.#write({ kind: 'message', text: encodeMessage(text) });
  }

  /**
   * A life cycle act of a referent: take charge, close (with the retention in years), reopen, extend the
   * retention. The core refuses what the state does not allow, and so does the server.
   *
   * @throws InDoubt while an earlier entry is in doubt: it is settled first ({@link OpenDossier.retry}).
   */
  async lifeAct(
    act: Extract<DossierAct, { kind: 'take-charge' | 'close' | 'reopen' | 'extend-retention' }>
  ): Promise<void> {
    if (this.pending !== null) throw new InDoubt(this.pending, null);
    Log.d('VSS', `life cycle act: ${act.kind}`);
    await this.upkeep();
    await this.#write(act);
  }

  /**
   * EXPORTS the dossier, RECORD FIRST: the log is read again, the export record is appended and the server
   * must have ACCEPTED it, and only then does `draw` build and save the file. A file is never made on a
   * consent that was withdrawn, already used by a colleague, or whose record did not land: a refused or
   * lost record means NO file. Two referents racing: the log is linear, so only the one whose record
   * stands (it quotes the head the other moved) ever reaches `draw`.
   *
   * @throws VssError `would-be-void` when no consent stands, or the record did not stand.
   * @throws InDoubt while an entry is in doubt, or the record's answer was lost.
   */
  async exportAfterRecord(covers: string, draw: () => Promise<void>): Promise<void> {
    if (this.pending !== null) throw new InDoubt(this.pending, null);
    Log.d('VSS', 'exporting: reading the consent first');
    await this.sync();
    if (!this.view?.case.consentOpen) {
      Log.d('VSS', 'no consent stands: nothing exported');
      throw new VssError('would-be-void');
    }
    if ((await this.upkeep()) > 0) await this.sync();
    const from = this.view?.length ?? 0;
    await this.#write({ kind: 'export-record', text: encodeMessage(covers) });
    await this.sync();
    // Matched by ACCOUNT, not device: the log names the account of a referent device, and a second
    // device of the same account is refused earlier (one referent phone per account holds the key), so
    // an entry of this account after `from` is this phone's own.
    const stands = this.view?.case.life.some(
      (entry) =>
        entry.kind === 'export' && entry.seq >= from && entry.account === referentSession.account
    );
    if (!stands) {
      Log.d('VSS', 'the export record did not stand: nothing exported');
      throw new VssError('would-be-void');
    }
    await draw();
  }

  /**
   * Sends again the entry whose answer was lost (decided again if its place was taken). An export
   * record is NEVER sent again blindly: it would be a record with no file behind it. It is dropped and
   * the log read again; if the first send did land, the log shows the export and the consent is used up
   * (the safe direction: the depositor must consent anew).
   */
  async retry(): Promise<void> {
    if (this.pending?.act.kind === 'export-record') {
      Log.d('VSS', 'an in-doubt export record is dropped, not sent again');
      this.pending = null;
      await this.sync();
      return;
    }
    return this.#write(null);
  }

  /** Does what this log owes from this phone ({@link keepUp}). Returns how many entries it wrote. */
  upkeep(): Promise<number> {
    return keepUp(
      () => this.view,
      (act) => this.#write(act)
    );
  }
}

/**
 * THE REFERENTS' NOTES of one dossier: a second log the depositor never reads, sealed to the team's
 * readers of the dossier alone (docs/wiki/protocols/vss-notes.md). Written like the dossier, judged on
 * the chain AND the dossier this phone holds: the main log is read before the notes, always.
 */
export class DossierNotes {
  view = $state.raw<NotesView | null>(null);
  notes = $state.raw<TalkLine[]>([]);
  /** What the referents' phones saw of the report's identity, in log order, each with who wrote it. */
  checks = $state.raw<{ seq: number; account: string; check: IdentityCheck }[]>([]);
  lost = $state(false);
  /** A note whose answer was lost: nothing else is written until it is settled. */
  get pending(): Pending<DossierAct> | null {
    return inDoubtNotes.get(doubtKey(this.dossier.id)) ?? null;
  }
  set pending(held: Pending<DossierAct> | null) {
    if (held) inDoubtNotes.set(doubtKey(this.dossier.id), held);
    else inDoubtNotes.delete(doubtKey(this.dossier.id));
  }
  /** The notes as the server last served them: what proves an entry was kept. */
  #served: string[] = [];

  constructor(readonly dossier: OpenDossier) {}

  /**
   * Reads the notes again. Notes quoting a chain or a dossier newer than this phone holds read both
   * again first; entries a restored server lost are handed back, once (`handingBack`).
   */
  async sync(handingBack = true): Promise<void> {
    const { id, team } = this.dossier;
    const served = await readNotes(id);
    let synced;
    try {
      synced = await syncNotes(team.hex, id, served.entries);
    } catch (e) {
      if (!(e instanceof VssError) || e.code !== 'chain-behind') throw e;
      await team.sync();
      await this.dossier.sync();
      synced = await syncNotes(team.hex, id, served.entries);
    }
    if (synced.giveBack.length > 0) {
      Log.d('VSS', `the server lost ${synced.giveBack.length} notes`);
      if (handingBack && (await handBack(synced.giveBack, (e) => restoreNoteEntries(id, e)))) {
        return this.sync(false);
      }
    }
    this.#served = served.entries;
    this.lost = synced.giveBack.length > 0;
    this.view = synced.view;
    this.notes = talkOf(synced.view.texts, true);
    this.checks = synced.view.texts.flatMap((note) => {
      const said = note.text === null ? null : decodeMessage(note.text);
      return said?.kind === 'check' && note.account !== null
        ? [{ seq: note.seq, account: note.account, check: said.check }]
        : [];
    });
  }

  #write(act: DossierAct | null): Promise<void> {
    const { id, team } = this.dossier;
    return settle(
      this,
      {
        // A note quotes the chain and the dossier: either moving decides it again.
        progress: () =>
          `${team.view?.length ?? 0}:${this.dossier.view?.length ?? 0}:${this.view?.length ?? 0}`,
        holds: (entry) => this.#served.includes(entry),
        write: (next) => writeNotesAct(team.hex, id, next),
        send: (entry) => appendNoteEntry(id, entry),
        reread: async () => {
          await team.sync();
          await this.dossier.sync();
          await this.sync();
        },
      },
      act
    );
  }

  /**
   * Writes a note for the team; the first one opens the notes. A new key goes first when owed.
   *
   * @throws InDoubt while an earlier note is in doubt: it is settled first ({@link DossierNotes.retry}).
   */
  async add(text: string): Promise<void> {
    if (this.pending !== null) throw new InDoubt(this.pending, null);
    await this.upkeep();
    await this.#write({ kind: 'message', text: encodeMessage(text) });
  }

  /**
   * Writes what this phone saw of the report's identity (`identity.ts`); the first note opens the notes
   * like any other. Nothing is written while a note is in doubt, nor once a verdict is there: the
   * first one is what a later phone compares with.
   */
  async recordCheck(check: IdentityCheck): Promise<boolean> {
    if (this.pending !== null || this.checks.length > 0) return false;
    await this.upkeep();
    await this.#write({ kind: 'message', text: encodeCheck(check) });
    return true;
  }

  /** Sends again the note whose answer was lost (decided again if its place was taken). */
  retry(): Promise<void> {
    return this.#write(null);
  }

  /** Does what the notes owe from this phone ({@link keepUp}); nothing before they are opened. */
  upkeep(): Promise<number> {
    return keepUp(
      () => (this.view?.open ? this.view : null),
      (act) => this.#write(act)
    );
  }
}

/**
 * Whether this phone may forget a destroyed dossier now: the open space is the signed-in account's, and
 * the chain is not mid-handover (a server that lost entries is being fed them, so what it says is not
 * yet to be believed).
 */
function mayForget(team: Team): boolean {
  if (team.lost) {
    Log.d('VSS', 'not forgetting destroyed dossiers: the chain is mid-handover');
    return false;
  }
  if (referentSession.account === null || referentSession.device === null) {
    Log.d('VSS', 'not forgetting destroyed dossiers: the space is closed');
    return false;
  }
  if (currentUserId() !== referentSession.account) {
    // The open space belongs to somebody else than the signed-in account: never delete on its word.
    Log.w('VSS', 'not forgetting destroyed dossiers: the open space is not the signed-in account');
    return false;
  }
  return true;
}

/**
 * Forgets one page the server listed, BOUND to what it settles: the ids go into the phone's durable ledger
 * first, then the confirmation (naming each generation) is sent, then EXACTLY the ids the server answers
 * it settled are dropped; the others (a notice written since: the device was re-added) are kept. A failure
 * (a locked phone, the disk, the network) is logged and goes no further: the ledger still holds the ids,
 * and the next walk settles them first ({@link settleLedger}). Says whether it all went through.
 */
async function forgetPage(team: Team, listed: Forgotten[]): Promise<boolean> {
  if (listed.length === 0) return true;
  if (!mayForget(team)) return false;
  const ids = listed.map((f) => f.id);
  try {
    await forgetLedger(team.hex, ids);
  } catch (e) {
    Log.w('VSS', `could not note ${ids.length} dossiers to forget: ${String(e)}`);
    return false;
  }
  let confirmed: string[];
  try {
    confirmed = await ackDestroyed(team.id, referentSession.device!, listed);
  } catch (e) {
    Log.w('VSS', `could not confirm ${ids.length} forgotten dossiers: ${String(e)}`);
    return false;
  }
  const settled = new Set(confirmed);
  try {
    await dropDossiers(
      team.hex,
      ids.filter((id) => settled.has(id)),
      ids.filter((id) => !settled.has(id))
    );
  } catch (e) {
    Log.w('VSS', `could not forget ${settled.size} confirmed dossiers: ${String(e)}`);
    return false;
  }
  Log.d('VSS', `forgot ${settled.size} dossiers, kept ${ids.length - settled.size}`);
  return true;
}

/**
 * Settles what an earlier walk left in the ledger (a confirmation whose answer was lost, a drop that
 * failed): each id was once named by the server, so it is dropped unless the server still lets THIS device
 * read it (re-added since: kept, and taken off the ledger). The probe is per device on purpose: a read
 * answers for any device of the account, and a sibling device still reading the dossier says nothing
 * about this one. A 404 is a valid drop HERE ONLY, because the id sits in the ledger: the server named it
 * to this device and the device is no longer a reader. Anything else (a transport failure, a 5xx, another
 * code) leaves the entry for the next walk.
 */
async function settleLedger(team: Team): Promise<void> {
  const left = await forgetLedger(team.hex, []);
  if (left.length === 0) return;
  Log.d('VSS', `settling ${left.length} dossiers left in the forget ledger`);
  const dropping: string[] = [];
  const releasing: string[] = [];
  for (const id of left) {
    try {
      await probeReader(team.id, id, referentSession.device!);
      releasing.push(id);
    } catch (e) {
      if (
        e instanceof ApiRefusalError &&
        (e.status === 404 || (e.status === 410 && e.code === 'destroyed'))
      ) {
        dropping.push(id);
      } else {
        Log.w('VSS', `could not settle a dossier of the forget ledger: ${String(e)}`);
      }
    }
  }
  if (dropping.length + releasing.length > 0) await dropDossiers(team.hex, dropping, releasing);
}

/**
 * Asks the server which dossiers this device must forget (destroyed, or removed from its readers) and
 * forgets them, a page at a time: each page is settled before the next is asked for, and the cursor only
 * moves forward, so the loop ends even when a confirmation fails.
 */
async function forgetNamedDestroyed(team: Team): Promise<void> {
  if (!mayForget(team)) return;
  try {
    await settleLedger(team);
  } catch (e) {
    Log.w('VSS', `could not settle the forget ledger: ${String(e)}`);
  }
  try {
    let after = '';
    for (;;) {
      const listed = await listDestroyed(team.id, referentSession.device!, after);
      if (!(await forgetPage(team, listed)) || listed.length < DESTROYED_PAGE) return;
      after = listed[listed.length - 1].id;
    }
  } catch (e) {
    Log.w('VSS', `could not list the dossiers to forget: ${String(e)}`);
  }
}

/** A scheme's dossiers, and the walk that keeps them owed to the right readers. */
export class Desk {
  rows = $state.raw<DossierRow[]>([]);
  /** Dossiers still owing work from this phone after the last walk. */
  owing = $state(0);

  constructor(readonly team: Team) {}

  async list(): Promise<void> {
    this.rows = await listDossiers(this.team.id);
    // What the server NAMES as destroyed is forgotten here, and only that: a list that no longer holds a
    // dossier proves nothing (a restored server loses rows), so it is never read as one.
    await forgetNamedDestroyed(this.team);
  }

  /**
   * Opens every dossier and does what it owes. A failure in one is logged and the walk goes on: one
   * broken log must not stop the handover of the others.
   */
  async walk(): Promise<number> {
    await this.list();
    let written = 0;
    let owing = 0;
    for (const row of this.rows) {
      const dossier = new OpenDossier(this.team, row.id);
      try {
        await dossier.sync();
        written += await dossier.upkeep();
        // The notes owe the same handover, judged on the dossier just kept up.
        const notes = new DossierNotes(dossier);
        await notes.sync();
        written += await notes.upkeep();
        // Every dossier gets its one identity verdict early, opened or not (identity.ts).
        await recordFirstSight(dossier, notes);
      } catch (e) {
        owing += 1;
        // A log owing what was just written into it is a defect, never an outage: it accuses.
        if (e instanceof VssError && e.code === 'stuck')
          Log.w('VSS', 'a dossier stays owing: stuck');
        else Log.d('VSS', `the walk could not keep a dossier up: ${String(e)}`);
      }
    }
    this.owing = owing;
    return written;
  }
}
