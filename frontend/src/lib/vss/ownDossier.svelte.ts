import type { VssCode, VssDossier } from '$lib/wasm/mls_wasm.js';
import type { Selections } from '$lib/forms/fillAnswers';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';
import {
  accessOf,
  appendEntry,
  heldBlobs,
  putBlobChunk,
  readBlobChunk,
  readDocument,
  readLog,
} from './anonymousApi';
import { resumeAttachment, type AttachmentRef, type ChunkSource } from './attachments';
import { decodeMessage, decodeReport, encodeMessage, type ReportIdentity } from './content';
import { isStale, mayHaveLanded } from './deposit';
import {
  lifeLines,
  onlyMessages,
  type CaseView,
  type LifeLine,
  type LifeWeeks,
  type SealedText,
} from './lifecycle';
import { readSignedDocument, type SchemeDocument } from './document';
import { judged, vssEngine, VssError } from './engine';
import { loadScheme, type Scheme } from './scheme';
import { judgeTail, tailStart } from './tailWatch';

/** One line of the talk: a message, or somebody who began to read. */
export type TalkLine =
  | {
      kind: 'message';
      seq: number;
      /** The referent who writes, null for the depositor. */
      account: string | null;
      /** Null when it does not open on this device, or comes from a newer app. */
      text: string | null;
    }
  | { kind: 'arrival'; seq: number; account: string }
  | LifeLine;

/**
 * The talk lines of the messages of a log. In the referents' `notes`, an identity verdict is no line:
 * the referents' page shows it beside the report.
 */
export function talkOf(
  messages: { seq: number; account: string | null; text: string | null }[],
  notes = false
): TalkLine[] {
  return messages.flatMap((message): TalkLine[] => {
    const said = message.text === null ? null : decodeMessage(message.text);
    // An identity verdict belongs to the NOTES, where it is no line of the talk. One in a dossier's
    // main log is a defect: shown as unreadable, and said.
    if (said?.kind === 'check' && notes) return [];
    if (said?.kind === 'check') Log.w('VSS', 'an identity verdict in a dossier main log');
    const text = said?.kind === 'text' ? said.text : null;
    return [{ kind: 'message', seq: message.seq, account: message.account, text }];
  });
}

/** The server moved on since the entry was written: read again, and decide again. */
const isRace = isStale;

/**
 * ONE'S OWN REPORT, opened with the follow-up code: what was answered, the talk, who reads it, and the
 * four things a depositor does with it. The code lives here and in the core's memory while the screen
 * is open, and nowhere else.
 */
export class OwnDossier {
  scheme = $state.raw<Scheme>(null!);
  /** The report as filed, with the form it was filed under. Null when this build cannot read it. */
  report = $state.raw<{ answers: Selections; identity?: ReportIdentity } | null>(null);
  document = $state.raw<SchemeDocument>(null!);
  talk = $state.raw<TalkLine[]>([]);
  excluded = $state.raw<string[]>([]);
  /** The phones anything written next may be sealed to, those still waiting for the key included. */
  readers = $state.raw<string[]>([]);
  /** The log was written under another list of referents than the one served: say so, loudly. */
  forked = $state(false);
  /**
   * The server served fewer entries than this page had seen, or another one where the last was: a log is
   * only appended to, so its end was hidden or rewritten. Sticky for as long as the page is open, and said
   * discreetly (the depositor has nothing to do but be told).
   */
  tailCut = $state(false);
  /** A new code was sent and no answer settles whether it took over: BOTH codes must be kept. */
  codeInDoubt = $state(false);
  /** Where the dossier stands, read from its signed log: received, taken, closed, withdrawn. */
  caseView = $state.raw<CaseView>(null!);
  /** The weeks the server keeps, only to draw a date. Null until the log was read. */
  weeks = $state.raw<LifeWeeks | null>(null);

  #code: VssCode;
  #entries: string[] = [];
  #dossier: VssDossier | null = null;
  #documentHash = '';
  /** Every entry written for a message not yet known to be in the log: any of them may have arrived. */
  #attempts: { text: string; entries: string[] } | null = null;

  private constructor(code: VssCode) {
    this.#code = code;
  }

  /**
   * Opens the report a typed code names.
   *
   * @throws VssError `bad-code` for a mistyped one, before anything is sent; ApiRefusalError 404 for
   *   one that opens nothing.
   */
  static async open(text: string): Promise<OwnDossier> {
    const engine = await vssEngine();
    const dossier = new OwnDossier(judged(() => engine.VssCode.parse(text)));
    await dossier.refresh();
    await dossier.#tellFaults();
    return dossier;
  }

  /** Reads what is new, and the list of referents it is judged against. */
  refresh(): Promise<void> {
    return this.#read(this.#code);
  }

  /** Where the report's files are read: with the code held now, which a new code replaces. */
  readonly files: ChunkSource = {
    held: () => heldBlobs(accessOf(this.#code)),
    chunk: (blob, index) => readBlobChunk(accessOf(this.#code), blob, index),
  };

  /** Finishes sending a file of the report from the same file picked again ({@link resumeAttachment}). */
  resume(ref: AttachmentRef, picked: File): Promise<void> {
    return resumeAttachment(ref, picked, {
      held: this.files.held,
      put: (blob, count, index, data) =>
        putBlobChunk(accessOf(this.#code), { blob, count, index, data }),
    });
  }

  /** Reads the log under `code`, which must be its depositor's, and changes nothing here if it fails. */
  async #read(code: VssCode): Promise<void> {
    const held = this.#entries;
    // From the last entry already held, so that a different head is seen and not only a shorter log.
    const from = tailStart(held);
    const log = await readLog(accessOf(code), from);
    if (judgeTail(held, log) !== 'fine') {
      // What is served contradicts what was seen: keep what was seen, and say so.
      this.tailCut = true;
      return;
    }
    const fresh = held.length === 0 ? log.entries : log.entries.slice(held.length - from);
    // After the log: the list is then at least as long as the one its last entry quotes.
    const scheme = await loadScheme(log.dispositif, this.scheme);
    const engine = await vssEngine();
    const entries = [...held, ...fresh];
    const dossier = judged(() => engine.VssDossier.replay(scheme.referents, code, log.id, entries));
    if (dossier.form() !== this.#documentHash) {
      const text = await readDocument(scheme.id, dossier.form());
      this.document = await readSignedDocument(text, dossier.form());
      this.#documentHash = dossier.form();
    }
    this.#dossier?.free();
    this.#dossier = dossier;
    this.#entries = entries;
    this.scheme = scheme;
    if (code !== this.#code) {
      this.#code.free();
      this.#code = code;
    }
    this.weeks = log.life ?? null;
    this.#draw(dossier);
    Log.d('VSS', `own report read: ${entries.length} entries`);
  }

  #draw(dossier: VssDossier): void {
    const [report, ...rest] = dossier.texts(this.#code) as SealedText[];
    this.report = report.text === null ? null : decodeReport(report.text);
    const arrivals = dossier.arrivals() as { seq: number; account: string }[];
    this.caseView = dossier.case_state() as CaseView;
    this.talk = [
      ...talkOf(onlyMessages(rest)),
      ...arrivals.map((arrival): TalkLine => ({ kind: 'arrival', ...arrival })),
      ...lifeLines(this.caseView, rest),
    ].sort((a, b) => a.seq - b.seq);
    this.excluded = dossier.excluded();
    this.readers = dossier.owed(this.scheme.referents);
    this.forked = dossier.is_forked();
  }

  /**
   * Adds what `write` decides, reading again whenever somebody wrote first. Each turn but the last is
   * caused by an entry of somebody else that landed, so this ends when they stop; a refusal with
   * nothing new behind it is thrown, and so is a lost answer. `write` gives null when there is nothing left to do.
   *
   * @param shown the phones the screen listed when the depositor decided. One more stops everything: they
   *   are SHOWN who would read before it is sealed to them.
   * @throws VssError `dropped` when the server said yes and serves a log without the entry.
   */
  async #append(shown: string[], write: (dossier: VssDossier) => string | null): Promise<void> {
    for (;;) {
      const entry = judged(() => write(this.#dossier!));
      if (entry === null) return;
      this.#checkShown(shown);
      const before = this.#position();
      try {
        await appendEntry(accessOf(this.#code), entry);
      } catch (e) {
        if (!isRace(e)) throw e;
        await this.refresh();
        if (this.#position() === before) throw e;
        Log.d('VSS', 'somebody wrote first, deciding again');
        continue;
      }
      await this.refresh();
      if (!this.#entries.includes(entry)) throw new VssError('dropped');
      return;
    }
  }

  #checkShown(shown: string[]): void {
    if (this.readers.some((id) => !shown.includes(id))) throw new VssError('readers-changed');
  }

  #position(): string {
    return `${this.#entries.length}/${this.scheme.referents.length()}`;
  }

  /**
   * Writes to the referents, after taking the key away from anybody who left, and making another when the
   * one in use does not open here. When the answer is lost it throws, and the same text sent again is
   * looked for in the log first: it may have arrived.
   */
  async send(text: string): Promise<void> {
    const shown = this.readers;
    await this.#tellFaults();
    await this.#append(shown, (dossier) =>
      dossier.needs_rekey(this.scheme.referents) || !dossier.holds_key(this.#code)
        ? dossier.write_rekey(this.scheme.referents, this.#code)
        : null
    );
    if (this.#attempts?.text === text) await this.refresh();
    else this.#attempts = { text, entries: [] };
    const { entries } = this.#attempts;
    await this.#append(shown, (dossier) => {
      if (entries.some((sent) => this.#entries.includes(sent))) return null;
      const entry = dossier.write_message(this.scheme.referents, this.#code, encodeMessage(text));
      entries.push(entry);
      return entry;
    });
    this.#attempts = null;
  }

  /**
   * Tells the referents to stop acting (`withdraw`). Immediate, and nothing is erased: the dossier stays
   * readable. A dossier already withdrawn, or closed, has nothing left to do.
   */
  async withdraw(): Promise<void> {
    Log.d('VSS', 'withdrawing the report');
    await this.#append(this.readers, (dossier) =>
      ['received', 'taken'].includes(this.caseView.state)
        ? dossier.write_withdraw(this.scheme.referents, this.#code)
        : null
    );
  }

  /** Asks for the erase, which the server carries out after the scheme's delay. */
  async requestErase(): Promise<void> {
    Log.d('VSS', 'asking for the report to be erased');
    await this.#append(this.readers, (dossier) =>
      this.caseView.erasePending
        ? null
        : dossier.write_erase_request(this.scheme.referents, this.#code)
    );
  }

  /** Takes an erase back: from any device, with the code. */
  async cancelErase(): Promise<void> {
    Log.d('VSS', 'cancelling the erase');
    await this.#append(this.readers, (dossier) =>
      this.caseView.erasePending
        ? dossier.write_erase_cancel(this.scheme.referents, this.#code)
        : null
    );
  }

  /**
   * Gives (or takes back) the consent to ONE export of the dossier. The text, sealed like a message, says
   * what it covers: the referents read it before exporting.
   */
  async consent(granted: boolean, scope: string): Promise<void> {
    Log.d('VSS', `consent to an export: ${granted ? 'given' : 'taken back'}`);
    await this.#append(this.readers, (dossier) =>
      this.caseView.consentOpen === granted
        ? null
        : dossier.write_consent(this.scheme.referents, this.#code, granted, encodeMessage(scope))
    );
  }

  /** The devices that would read on without `account`, with the phones `kept`. */
  readersWithout(account: string, kept: string[]): string[] {
    return judged(() => this.#dossier!.readers_without(this.scheme.referents, account, kept));
  }

  /** Keeps somebody out of everything that comes next, for ever. */
  async exclude(account: string, kept: string[]): Promise<void> {
    await this.#append(this.readers, (dossier) =>
      this.excluded.includes(account)
        ? null
        : dossier.write_exclude(this.scheme.referents, this.#code, account, kept)
    );
  }

  /** Draws the code that could replace this one. It opens nothing until {@link replaceCode}. */
  async drawCode(): Promise<VssCode> {
    const engine = await vssEngine();
    return judged(() => engine.VssCode.generate());
  }

  /**
   * Replaces the code: the old one opens nothing more. `next` was shown and kept BEFORE this, since a
   * lost answer would leave a report nobody's code opens.
   *
   * It is done when the log, read under `next`, names it as its depositor, and on no other word of the
   * server. Until then {@link codeInDoubt} says whether `next` may already be the one that opens.
   */
  async replaceCode(next: VssCode): Promise<void> {
    try {
      await this.#rotate(next);
    } catch (e) {
      // The old code opening nothing is also what a change that landed looks like.
      if (!this.codeInDoubt || !(mayHaveLanded(e) || isGone(e))) throw e;
      if (!(await this.#adopt(next))) throw e;
      return;
    }
    if (!(await this.#adopt(next))) throw new VssError('dropped');
  }

  async #rotate(next: VssCode): Promise<void> {
    const shown = this.readers;
    for (;;) {
      this.#checkShown(shown);
      const entry = judged(() =>
        this.#dossier!.write_rotation(this.scheme.referents, this.#code, next)
      );
      const before = this.#position();
      const doubted = this.codeInDoubt;
      this.codeInDoubt = true;
      try {
        await appendEntry(accessOf(this.#code), entry);
        return;
      } catch (e) {
        if (!mayHaveLanded(e)) this.codeInDoubt = doubted;
        if (!isRace(e)) throw e;
        await this.refresh();
        if (this.#position() === before) throw e;
      }
    }
  }

  /** Goes on under `next` if the log says it is the depositor's code; false when it opens nothing. */
  async #adopt(next: VssCode): Promise<boolean> {
    try {
      await this.#read(next);
    } catch (e) {
      if (isGone(e)) return false;
      throw e;
    }
    this.codeInDoubt = false;
    return true;
  }

  /** Says that a key sealed to this report does not open, so that a referent hands it over again. */
  async #tellFaults(): Promise<void> {
    try {
      for (const generation of this.#dossier!.untold_faults(this.#code)) {
        await this.#append(this.readers, (dossier) =>
          dossier.untold_faults(this.#code).includes(generation)
            ? dossier.write_seal_fault(this.scheme.referents, this.#code, generation)
            : null
        );
      }
    } catch (e) {
      // The report still reads but for those messages, which the screen shows as unreadable.
      Log.d('VSS', 'a faulty key was not told of', e);
    }
  }

  /** Forgets the code and everything it opened. */
  close(): void {
    this.#dossier?.free();
    this.#dossier = null;
    this.#code.free();
  }
}

/** The server knows no report under this code. */
export function isGone(e: unknown): boolean {
  return e instanceof ApiRefusalError && e.status === 404;
}
