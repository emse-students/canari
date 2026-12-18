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
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { readScheme } from '../anonymousApi';
import { decodeMessage, decodeReport, type Report } from '../content';
import { readSignedDocument, type SchemeDocument } from '../document';
import { dispositifHex, VssError } from '../engine';
import type { TalkLine } from '../ownDossier.svelte';
import {
  appendDossierEntry,
  appendTeamEntry,
  listDossiers,
  readDossier,
  type DossierRow,
} from './api';
import {
  cardOf,
  forget,
  lock,
  syncDossier,
  syncTeam,
  unlock,
  writeDossierAct,
  writeTeamAct,
  type DossierAct,
  type DossierView,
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
 * Sends what `write` decides, reading the log again after. A refusal with somebody else's entry behind
 * it is decided again on the new state; one with nothing new behind it is thrown.
 *
 * @param pending the bytes a lost answer left, sent again before anything new is written.
 * @returns the bytes still in doubt (a lost answer), or null once the log holds them or refused them.
 */
async function append(
  length: () => number,
  pending: string | null,
  write: () => Promise<string | null>,
  send: (entry: string) => Promise<unknown>,
  reread: () => Promise<void>
): Promise<void> {
  let entry = pending;
  for (;;) {
    entry ??= await write();
    if (entry === null) return;
    const before = length();
    try {
      await send(entry);
      await reread();
      return;
    } catch (e) {
      if (mayHaveLanded(e)) throw new InDoubt(entry, e);
      if (!(e instanceof ApiRefusalError)) throw e;
      await reread();
      if (length() <= before) throw e;
      Log.d('VSS', 'somebody wrote first: deciding again on the new state');
      entry = null;
    }
  }
}

/** A send whose answer was lost: the same bytes are sent again, never new ones. */
export class InDoubt extends Error {
  constructor(
    readonly entry: string,
    readonly cause: unknown
  ) {
    super('reporting scheme: an entry is in doubt');
    this.name = 'InDoubt';
  }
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
  /** An act whose answer was lost. */
  pending = $state<string | null>(null);
  #pendingDocument: string | undefined = undefined;

  constructor(readonly id: string) {}

  get hex(): string {
    return dispositifHex(this.id);
  }

  /** Whether this phone is in post now. */
  get inPost(): boolean {
    return this.view?.me.account !== null && this.view?.me.account !== undefined;
  }

  /** Reads the chain and the document again, judged on this phone. */
  async sync(): Promise<void> {
    const served = await readScheme(this.id);
    const synced = await syncTeam(this.hex, served.chain);
    this.lost = synced.giveBack.length > 0;
    if (this.lost) Log.d('VSS', `the server lost ${synced.giveBack.length} chain entries`);
    this.view = synced.view;
    this.document =
      synced.view.form && served.document !== null
        ? await readSignedDocument(served.document, synced.view.form)
        : null;
  }

  /** Signs and sends an act; `document` with a `publish-form` alone. */
  async act(act: TeamAct | null, document?: string): Promise<void> {
    if (act !== null) this.#pendingDocument = document;
    try {
      await append(
        () => this.view?.length ?? 0,
        this.pending,
        async () => (act === null ? null : writeTeamAct(this.hex, act)),
        (entry) => appendTeamEntry(this.id, entry, this.#pendingDocument),
        () => this.sync()
      );
      this.pending = null;
    } catch (e) {
      if (e instanceof InDoubt) this.pending = e.entry;
      else this.pending = null;
      throw e;
    }
  }

  /** Sends again the act whose answer was lost. */
  retry(): Promise<void> {
    return this.act(null);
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
  lost = $state(false);
  pending = $state<string | null>(null);

  constructor(
    readonly team: Team,
    readonly id: string
  ) {}

  /** Reads the log again, judged on this phone with its keys. The chain is read first. */
  async sync(): Promise<void> {
    const served = await readDossier(this.id);
    let synced;
    try {
      synced = await syncDossier(this.team.hex, this.id, served.entries);
    } catch (e) {
      if (!(e instanceof VssError) || e.code !== 'chain-behind') throw e;
      await this.team.sync();
      synced = await syncDossier(this.team.hex, this.id, served.entries);
    }
    this.lost = synced.giveBack.length > 0;
    if (this.lost) Log.d('VSS', `the server lost ${synced.giveBack.length} dossier entries`);
    this.#draw(synced.view);
  }

  #draw(view: DossierView): void {
    this.view = view;
    const [report, ...messages] = view.texts;
    this.report = report?.text ? decodeReport(report.text) : null;
    this.talk = [
      ...messages.map((message): TalkLine => ({
        kind: 'message',
        seq: message.seq,
        account: message.account,
        text: message.text === null ? null : decodeMessage(message.text),
      })),
      ...view.arrivals.map((arrival): TalkLine => ({ kind: 'arrival', ...arrival })),
    ].sort((a, b) => a.seq - b.seq);
  }

  async #write(act: DossierAct | null): Promise<void> {
    try {
      await append(
        () => this.view?.length ?? 0,
        this.pending,
        async () => (act === null ? null : writeDossierAct(this.team.hex, this.id, act)),
        (entry) => appendDossierEntry(this.id, entry),
        async () => {
          await this.team.sync();
          await this.sync();
        }
      );
      this.pending = null;
    } catch (e) {
      this.pending = e instanceof InDoubt ? e.entry : null;
      throw e;
    }
  }

  /** Writes a message to the depositor and the other readers. A new key goes first when owed. */
  async send(text: string): Promise<void> {
    await this.upkeep();
    await this.#write({ kind: 'message', text });
  }

  /** Sends again the entry whose answer was lost. */
  retry(): Promise<void> {
    return this.#write(null);
  }

  /**
   * Does what this log owes from this phone: a new key where a reader left, the keys each newcomer
   * lacks, the seals that do not open told. Read from the log at each step, so an interrupted walk
   * resumes where it stopped. Returns how many entries it wrote.
   */
  async upkeep(): Promise<number> {
    let written = 0;
    for (;;) {
      const view = this.view;
      if (view === null) return written;
      const next: DossierAct | null = view.needsRekey
        ? { kind: 'rekey' }
        : view.untoldFaults.length > 0
          ? { kind: 'seal-fault', generation: view.untoldFaults[0] }
          : view.admissions.length > 0
            ? { kind: 'admit', device: view.admissions[0].device }
            : null;
      if (next === null) return written;
      Log.d('VSS', `upkeep: ${next.kind}`);
      const before = view.length;
      await this.#write(next);
      // Nothing moved: the same act would be decided again for ever. The log says what is owed, so
      // an act that changed nothing is a defect to report, never a loop.
      if ((this.view?.length ?? 0) <= before) {
        Log.d('VSS', `upkeep: ${next.kind} changed nothing - stopped`);
        return written;
      }
      written += 1;
    }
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
      } catch (e) {
        owing += 1;
        Log.d('VSS', `the walk could not keep a dossier up: ${String(e)}`);
      }
    }
    this.owing = owing;
    return written;
  }
}
