import type { Exclusions, VssChain } from './vss-chain';
import {
  type Hex,
  Reader,
  SEAL_BYTES,
  SEAL_SUITE,
  checkSuite,
  VssRefusal,
  ZERO_HASH,
  isDeadKey,
  lp,
  readPayload,
  sha256,
  splitEntry,
  verifies,
  voided,
} from './vss-codec';
import { type DossierRoom, type Need, Shares } from './vss-room';

/**
 * A dossier's log, judged as `frontend/mls-core/src/vss/dossier.rs` judges it (read that file for the
 * reasons: this one keeps its names and its order). The server opens nothing: it knows who holds
 * which key, never a key.
 */

const DOSSIER_LABEL = Buffer.from('canari-vss-dossier-v2');
/** The referents' notes on a dossier: the same format plus the main log's head (`notes.rs`). */
const NOTES_LABEL = Buffer.from('canari-vss-notes-v2');
/** The classical labels, sealed over X25519 alone. */
const RETIRED_LABELS = ['canari-vss-dossier-v1', 'canari-vss-notes-v1'];

/** Which of a dossier's two logs is judged: the report and the talk, or the referents' notes. */
export type LogKind = 'main' | 'notes';
const DOSSIER_ID_LABEL = 'canari-vss-dossier-id-v1';
const ROTATE_LABEL = 'canari-vss-rotate-v2';
const ZERO_NONCE = Buffer.alloc(24);

/** What brings a depositor back: the locator, and the hash of the token. */
export interface VssAccess {
  locator: Hex;
  tokenHash: Hex;
}

interface History {
  generations: number[];
  missing: number[];
}

export type DossierAction =
  | {
      kind: 'open';
      sealingKey: Hex;
      access: VssAccess;
      /** The hash of the form version the report was filed under. */
      form: Hex;
      excluded: string[];
      kept: Hex[];
      seals: Hex[];
    }
  | { kind: 'message' }
  | { kind: 'admit'; reader: Hex; history: History }
  | { kind: 'exclude'; account: string; kept: Hex[]; seals: Hex[] }
  | { kind: 'rekey'; seals: Hex[] }
  | {
      kind: 'rotate-depositor';
      id: Hex;
      sealingKey: Hex;
      access: VssAccess;
      accepted: Buffer;
      seals: Hex[];
      history: History;
    }
  | { kind: 'seal-fault'; generation: number }
  | { kind: 'open-notes'; seals: Hex[] }
  | { kind: 'take-charge' }
  | { kind: 'close'; years: number }
  | { kind: 'reopen' }
  | { kind: 'extend-retention'; years: number }
  | { kind: 'withdraw' }
  | { kind: 'erase-request' }
  | { kind: 'erase-cancel' }
  | { kind: 'consent'; granted: boolean }
  | { kind: 'export-record' };

/** The longest retention a closure or an extension may name (`MAX_RETENTION_YEARS` in dossier.rs). */
export const MAX_RETENTION_YEARS = 30;

/** The kinds of the life cycle (types 8 to 16): what the store acts on, in `vss-life.ts`. */
export const LIFE_KINDS = [
  'take-charge',
  'close',
  'reopen',
  'extend-retention',
  'withdraw',
  'erase-request',
  'erase-cancel',
  'consent',
  'export-record',
] as const;
export type LifeKind = (typeof LIFE_KINDS)[number];
export const isLife = (
  action: DossierAction
): action is Extract<DossierAction, { kind: LifeKind }> =>
  (LIFE_KINDS as readonly string[]).includes(action.kind);

/** Where a dossier stands, read from its log: what the referents and the depositor are shown. */
export type CaseState = 'received' | 'taken' | 'closed' | 'withdrawn';

/** A retention in whole years, between 1 and the bound: another number does not parse. */
function readYears(r: Reader): number {
  const years = r.u32();
  if (years < 1 || years > MAX_RETENTION_YEARS) throw new VssRefusal('malformed');
  return years;
}

/** One seal: only its suite id is read, the rest is the apps' business. */
function readSeal(r: Reader): void {
  checkSuite(r.take(SEAL_BYTES)[0]);
}

/** The readers a new key is sealed to; the seals themselves are the apps' business. */
function readNewKey(r: Reader): Hex[] {
  r.take(32);
  return r.list(32 + SEAL_BYTES, () => {
    const reader = r.hex(32);
    readSeal(r);
    return reader;
  });
}

function readHistory(r: Reader): History {
  const generations = r.list(4 + SEAL_BYTES, () => {
    const generation = r.u32();
    readSeal(r);
    return generation;
  });
  return { generations, missing: r.list(4, () => r.u32()) };
}

const readAccess = (r: Reader): VssAccess => ({ locator: r.hex(16), tokenHash: r.hex(32) });

const ascending = <T>(list: T[]) => list.every((x, i) => i === 0 || list[i - 1] < x);

function readKept(r: Reader): Hex[] {
  const kept = r.list(32, () => r.hex(32));
  if (!ascending(kept)) throw new VssRefusal('malformed');
  return kept;
}

/** Reads an action of a `log` log: a notes log has no exclusion and no depositor, and its type 1 opens it. */
function readAction(log: LogKind, type: number, r: Reader): DossierAction {
  if (log === 'notes' && type === 1) return { kind: 'open-notes', seals: readNewKey(r) };
  if (log === 'notes' && (type === 4 || type === 6 || (type >= 8 && type <= 16))) {
    throw new VssRefusal('malformed');
  }
  switch (type) {
    case 1: {
      const sealingKey = r.sealingKey();
      const access = readAccess(r);
      const form = r.hex(32);
      const excluded = r.list(5, () => r.account());
      if (!ascending(excluded)) throw new VssRefusal('malformed');
      return {
        kind: 'open',
        sealingKey,
        access,
        form,
        excluded,
        kept: readKept(r),
        seals: readNewKey(r),
      };
    }
    case 2:
      return { kind: 'message' };
    case 3:
      return { kind: 'admit', reader: r.hex(32), history: readHistory(r) };
    case 4:
      return { kind: 'exclude', account: r.account(), kept: readKept(r), seals: readNewKey(r) };
    case 5:
      return { kind: 'rekey', seals: readNewKey(r) };
    case 6:
      return {
        kind: 'rotate-depositor',
        id: r.hex(32),
        sealingKey: r.sealingKey(),
        access: readAccess(r),
        accepted: r.take(64),
        seals: readNewKey(r),
        history: readHistory(r),
      };
    case 7:
      return { kind: 'seal-fault', generation: r.u32() };
    case 8:
      return { kind: 'take-charge' };
    case 9:
      return { kind: 'close', years: readYears(r) };
    case 10:
      return { kind: 'reopen' };
    case 11:
      return { kind: 'extend-retention', years: readYears(r) };
    case 12:
      return { kind: 'withdraw' };
    case 13:
      return { kind: 'erase-request' };
    case 14:
      return { kind: 'erase-cancel' };
    case 15: {
      const granted = r.u8();
      if (granted > 1) throw new VssRefusal('malformed');
      return { kind: 'consent', granted: granted === 1 };
    }
    case 16:
      return { kind: 'export-record' };
    default:
      throw new VssRefusal('update-required');
  }
}

/** What an entry that stands was, and the room it leaves. */
export interface DossierPush {
  author: Hex;
  action: DossierAction;
  room: DossierRoom;
}

/** Whether a handover speaks of every generation up to `current`, once each. */
function covers({ generations, missing }: History, current: number): boolean {
  const named = [...generations, ...missing].sort((a, b) => a - b);
  return (
    ascending(generations) &&
    ascending(missing) &&
    named.length === current + 1 &&
    named.every((g, i) => g === i)
  );
}

/** Refuses a log entry of another label: a classical one as `retired-format`, else as a newer app's. */
function checkLabel(label: Buffer, expected: Buffer): void {
  if (label.equals(expected)) return;
  const retired = RETIRED_LABELS.includes(label.toString('latin1'));
  throw new VssRefusal(retired ? 'retired-format' : 'update-required');
}

/** The dossier an `open` entry creates, read before anything is judged. */
export function dossierIdOf(entry: Buffer): Hex {
  const r = new Reader(splitEntry(entry).body);
  checkLabel(r.lp(), DOSSIER_LABEL);
  r.take(16);
  return r.hex(32);
}

/** A replayed dossier. */
export class VssDossier {
  private readonly hashes: Hex[] = [];
  private quoted = 0;
  private excluded: Exclusions = { accounts: new Set(), kept: new Set() };
  /** A main log's exclusions, each with the length once it was in. */
  private readonly exclusions: [number, Exclusions][] = [];
  /** For a notes log, its dossier's main log, as the caller holds it now. */
  private main: VssDossier | null = null;
  /** For a notes log, the highest main log length quoted by an entry that stands. */
  private mainQuoted = 0;
  /** Who holds each key. */
  private readonly generations: Set<Hex>[] = [];
  /** `generation:reader` of each fault reported. */
  private readonly faults = new Set<string>();
  /** `writer:reader` of each handover. */
  private readonly admitted = new Set<string>();
  private readonly team = new Shares();
  /** By key, so a new follow-up code starts again: whoever stole the old one has not spent it. */
  private readonly own = new Shares();
  private readonly repairs = new Shares();
  private bytes = 0;
  /** The life cycle, read from the log alone (`apply_life` in dossier.rs). */
  caseState: CaseState = 'received';
  /** The form version the report was filed under: its numbers, not the scheme's current ones, bind the dossier. */
  form: Hex | null = null;
  /** The referent who took charge, or closed; null when received or withdrawn. */
  caseBy: string | null = null;
  /** The retention a closed dossier carries, in years. */
  retentionYears: number | null = null;
  /** Whether an erase was asked for and not taken back. */
  erasePending = false;
  /** Whether the depositor's consent to an export stands. */
  consentOpen = false;
  depositor: Hex | null = null;
  access: VssAccess | null = null;

  constructor(
    private readonly dispositif: Hex,
    readonly id: Hex,
    readonly log: LogKind = 'main'
  ) {}

  /** Rebuilds the state from stored entries, whose signatures were checked when they came in. */
  static stored(dispositif: Hex, id: Hex, chain: VssChain, entries: Buffer[]): VssDossier {
    const dossier = new VssDossier(dispositif, id);
    for (const entry of entries) dossier.push(chain, entry, true);
    return dossier;
  }

  /** Rebuilds a dossier's notes from stored entries, judged against its main log. */
  static storedNotes(main: VssDossier, chain: VssChain, entries: Buffer[]): VssDossier {
    const notes = new VssDossier(main.dispositif, main.id, 'notes').see(main);
    for (const entry of entries) notes.push(chain, entry, true);
    return notes;
  }

  /** Takes the main log a notes log is judged against. */
  see(main: VssDossier): this {
    this.main = main;
    return this;
  }

  /** The main log length the last standing notes entry quotes. */
  get quotedMainLength(): number {
    return this.mainQuoted;
  }

  /** Whether a head is a point of this log; null when it is longer than what is held. */
  private contains(length: number, hash: Hex): boolean | null {
    if (length > this.length) return null;
    return length > 0 && this.hashes[length - 1] === hash;
  }

  /** Who this main log excluded once its first `length` entries were in. */
  private excludedAt(length: number): Exclusions {
    const found = this.exclusions.filter(([at]) => at <= length).pop();
    return found?.[1] ?? { accounts: new Set(), kept: new Set() };
  }

  get length(): number {
    return this.hashes.length;
  }

  /** Who holds the current key, sorted: the only people this dossier exists for. */
  get readers(): Hex[] {
    return [...(this.generations[this.generations.length - 1] ?? [])].sort();
  }

  /** The chain length the last standing entry quotes. */
  get quotedLength(): number {
    return this.quoted;
  }

  /** Appends one entry and says what it did. Throws as {@link VssChain.push} does. */
  push(chain: VssChain, entry: Buffer, signatureChecked = false): DossierPush {
    const { body, signature } = splitEntry(entry);
    const r = new Reader(body);
    const notes = this.log === 'notes';
    checkLabel(r.lp(), notes ? NOTES_LABEL : DOSSIER_LABEL);
    const follows = [
      r.hex(16) === this.dispositif,
      r.hex(32) === this.id,
      r.u32() === this.length,
      r.hex(32) === (this.hashes[this.length - 1] ?? ZERO_HASH),
    ].every(Boolean);
    if (!follows) throw new VssRefusal('broken-chain');
    const at = r.u32();
    const head = r.hex(32);
    const mainHead = notes ? { length: r.u32(), hash: r.hex(32) } : null;
    const author = r.hex(32);
    const generation = r.u32();
    const type = r.u8();
    const clear = r.lp();
    const nonce = r.take(24);
    const ciphertext = r.lp();
    r.finish();
    try {
      const action = readPayload(clear, (p) => readAction(this.log, type, p));
      if (!signatureChecked && !verifies(author, body, signature)) throw voided('Signature');
      if (!this.mayWrite(author)) throw voided('Author');
      const known = chain.contains(at, head);
      if (known === null) throw new VssRefusal('chain-behind');
      if (!known) throw voided('Head');
      if (mainHead) {
        const mainKnown = this.mainLog().contains(mainHead.length, mainHead.hash);
        if (mainKnown === null) throw new VssRefusal('chain-behind');
        if (!mainKnown) throw voided('Head');
      }
      if (at < this.quoted || (mainHead && mainHead.length < this.mainQuoted)) throw voided('Head');
      // A notes entry is judged under the exclusions of the main log head it quotes.
      const excluded = mainHead ? this.mainLog().excludedAt(mainHead.length) : this.excluded;
      const empty = ciphertext.length === 0 && nonce.equals(ZERO_NONCE);
      const hasText = ['open', 'open-notes', 'message', 'consent', 'export-record'].includes(
        action.kind
      );
      if (hasText === empty) throw voided('Payload');
      const byDepositor = !notes && (this.depositor === null || author === this.depositor);
      const writer = byDepositor ? author : (chain.accountAt(author, at) ?? '');
      const need = this.needOf(chain, at, author, writer, action, excluded);
      this.apply(chain, at, author, generation, action, excluded);
      this.quoted = at;
      if (mainHead) this.mainQuoted = mainHead.length;
      this.hashes.push(sha256(entry));
      this.bytes += entry.length;
      if (action.kind === 'admit') this.admitted.add(`${writer}:${action.reader}`);
      const talk = byDepositor ? this.own : this.team;
      const used = need === 'repair' ? this.repairs : talk;
      if (need === 'repair' || need === 'ordinary') used.add(writer, entry.length);
      const room = {
        need,
        byDepositor,
        log: { entries: this.length, bytes: this.bytes },
        mine: used.of(writer),
        team: this.team.total,
      };
      return { author, action, room };
    } catch (e) {
      if (e instanceof VssRefusal && e.code.startsWith('void:')) this.hashes.push(sha256(entry));
      throw e;
    }
  }

  /** What an entry is for, read from the state it arrives on. */
  private needOf(
    chain: VssChain,
    at: number,
    author: Hex,
    writer: string,
    action: DossierAction,
    excluded: Exclusions
  ): Need {
    const current = this.generations.length - 1;
    switch (action.kind) {
      case 'message':
      case 'open-notes':
        return 'ordinary';
      // The depositor's own safeguards go through while the log has room at all: a pressured erase must
      // always be cancellable. Everything else of the life cycle waits its turn, so two referents
      // handing a dossier to one another for ever cannot fill it.
      case 'withdraw':
      case 'erase-request':
      case 'erase-cancel':
        return 'owed';
      case 'take-charge':
      case 'close':
      case 'reopen':
      case 'extend-retention':
      case 'consent':
      case 'export-record':
        return 'ordinary';
      case 'seal-fault':
        return this.faults.has(`${action.generation}:${author}`) ? 'idle' : 'repair';
      case 'admit': {
        const { reader, history } = action;
        // A rekey may have named a newcomer first: they hold the last key and still lack the past.
        const gives = history.generations.some((g) => !this.generations[g]?.has(reader));
        if (gives && !this.admitted.has(`${writer}:${reader}`)) return 'owed';
        const faulty = [...this.faults].some((fault) => fault.endsWith(`:${reader}`));
        return gives || faulty ? 'repair' : 'idle';
      }
      case 'rekey': {
        const owed =
          (this.log === 'notes' || this.depositor) &&
          this.owedAt(chain, at, this.depositor, excluded);
        if (owed && this.readers.some((reader) => !owed.includes(reader))) return 'owed';
        const faulty = [...this.faults].some((fault) => fault.startsWith(`${current}:`));
        return faulty ? 'repair' : 'idle';
      }
      default:
        return 'owed';
    }
  }

  private mayWrite(author: Hex): boolean {
    const current = this.generations[this.generations.length - 1];
    if (current) return current.has(author);
    // A notes log is opened by a referent its first entry names: judged with the chain, in `apply`.
    return (
      this.log === 'notes' || sha256(lp(DOSSIER_ID_LABEL), Buffer.from(author, 'hex')) === this.id
    );
  }

  private mainLog(): VssDossier {
    if (!this.main) throw new Error('a notes log is judged against its main log');
    return this.main;
  }

  private apply(
    chain: VssChain,
    at: number,
    author: Hex,
    generation: number,
    action: DossierAction,
    excluded: Exclusions
  ): void {
    if (action.kind === 'open') {
      if (this.length !== 0) throw voided('Subject');
      if (isDeadKey(action.sealingKey)) throw voided('Device');
      const root = chain.rootAt(at);
      const excluded = { accounts: new Set(action.excluded), kept: new Set(action.kept) };
      if (root === null || excluded.accounts.has(root)) throw voided('Subject');
      if (!chain.mayKeep(at, action.kept, excluded)) throw voided('Subject');
      this.checkNewKey(chain, at, generation, action.seals, author, excluded);
      if (action.seals.length < 2) throw voided('Readers');
      this.depositor = author;
      this.form = action.form;
      this.access = action.access;
      this.exclusions.push([this.length + 1, excluded]);
      this.excluded = excluded;
      this.generations.push(new Set(action.seals));
      return;
    }
    if (action.kind === 'open-notes') {
      // Opened once, by the first entry that stands: a void one before it blocks nothing.
      if (this.generations.length !== 0) throw voided('Subject');
      if (chain.accountAt(author, at) === null) throw voided('Author');
      this.checkNewKey(chain, at, generation, action.seals, null, excluded);
      if (!action.seals.includes(author)) throw voided('Author');
      this.generations.push(new Set(action.seals));
      return;
    }
    const { depositor } = this;
    if (this.log === 'main' ? depositor === null : this.generations.length === 0) {
      throw voided('Author');
    }
    const isDepositor = depositor !== null && author === depositor;
    if (!isDepositor && chain.accountAt(author, at) === null) throw voided('Author');
    const current = this.generations.length - 1;
    const makesKey = 'seals' in action;
    if (!makesKey && generation !== current) throw voided('Generation');
    switch (action.kind) {
      case 'message': {
        const owed = this.owedAt(chain, at, depositor, excluded);
        if (this.readers.some((reader) => !owed.includes(reader))) throw voided('Readers');
        return;
      }
      case 'admit':
        if (!this.owedAt(chain, at, depositor, excluded).includes(action.reader)) {
          throw voided('Readers');
        }
        if (!covers(action.history, current) || action.history.missing.includes(current)) {
          throw voided('Generation');
        }
        this.handOver(action.reader, action.history);
        return;
      case 'exclude': {
        if (!isDepositor || depositor === null) throw voided('Authority');
        if (chain.rootAt(at) === action.account || this.excluded.accounts.has(action.account)) {
          throw voided('Subject');
        }
        const next = {
          accounts: new Set([...this.excluded.accounts, action.account]),
          kept: new Set([...this.excluded.kept, ...action.kept]),
        };
        if (!chain.mayKeep(at, action.kept, next)) throw voided('Subject');
        this.checkNewKey(chain, at, generation, action.seals, depositor, next);
        this.exclusions.push([this.length + 1, next]);
        this.excluded = next;
        break;
      }
      case 'rekey':
        this.checkNewKey(chain, at, generation, action.seals, depositor, excluded);
        break;
      case 'rotate-depositor': {
        if (!isDepositor || depositor === null) throw voided('Authority');
        const message = Buffer.concat([
          lp(ROTATE_LABEL),
          Buffer.from(this.dispositif + this.id + action.id, 'hex'),
          Buffer.from([SEAL_SUITE]),
          Buffer.from(action.sealingKey, 'hex'),
        ]);
        if (
          action.id === depositor ||
          isDeadKey(action.sealingKey) ||
          !verifies(action.id, message, action.accepted)
        ) {
          throw voided('Device');
        }
        if (!covers(action.history, current)) throw voided('Generation');
        this.checkNewKey(chain, at, generation, action.seals, action.id, excluded);
        this.handOver(action.id, action.history);
        this.depositor = action.id;
        this.access = action.access;
        break;
      }
      case 'seal-fault':
        if (action.generation > current) throw voided('Generation');
        this.faults.add(`${action.generation}:${author}`);
        return;
      default:
        if (action.kind === 'consent' || action.kind === 'export-record') {
          // A text sealed while somebody no longer owed can still read it must not stand.
          const owed = this.owedAt(chain, at, depositor, excluded);
          if (this.readers.some((reader) => !owed.includes(reader))) throw voided('Readers');
        }
        this.applyLife(chain, at, author, isDepositor, action);
        return;
    }
    this.generations.push(new Set(action.seals));
  }

  /** The life cycle: who may do what from which state (`apply_life` in dossier.rs). */
  private applyLife(
    chain: VssChain,
    at: number,
    author: Hex,
    isDepositor: boolean,
    action: Extract<DossierAction, { kind: LifeKind }>
  ): void {
    const account = isDepositor ? null : chain.accountAt(author, at);
    const byReferent = (): string => {
      if (account === null) throw voided('Authority');
      return account;
    };
    const byDepositor = (): void => {
      if (!isDepositor) throw voided('Authority');
    };
    const open = this.caseState === 'received' || this.caseState === 'taken';
    switch (action.kind) {
      case 'take-charge': {
        const who = byReferent();
        if (!(
          this.caseState === 'received' ||
          (this.caseState === 'taken' && this.caseBy !== who)
        )) {
          throw voided('Subject');
        }
        this.caseState = 'taken';
        this.caseBy = who;
        return;
      }
      case 'close': {
        const who = byReferent();
        if (!open) throw voided('Subject');
        this.caseState = 'closed';
        this.caseBy = who;
        this.retentionYears = action.years;
        return;
      }
      case 'reopen': {
        const who = byReferent();
        if (this.caseState !== 'closed') throw voided('Subject');
        this.caseState = 'taken';
        this.caseBy = who;
        this.retentionYears = null;
        return;
      }
      case 'extend-retention':
        byReferent();
        if (this.caseState !== 'closed' || action.years <= (this.retentionYears ?? 0)) {
          throw voided('Subject');
        }
        this.retentionYears = action.years;
        return;
      case 'withdraw':
        byDepositor();
        if (!open) throw voided('Subject');
        this.caseState = 'withdrawn';
        this.caseBy = null;
        return;
      case 'erase-request':
        byDepositor();
        if (this.erasePending) throw voided('Subject');
        this.erasePending = true;
        return;
      case 'erase-cancel':
        byDepositor();
        if (!this.erasePending) throw voided('Subject');
        this.erasePending = false;
        return;
      case 'consent':
        byDepositor();
        if (this.consentOpen === action.granted) throw voided('Subject');
        this.consentOpen = action.granted;
        return;
      case 'export-record':
        byReferent();
        if (!this.consentOpen) throw voided('Subject');
        this.consentOpen = false;
    }
  }

  private handOver(reader: Hex, history: History): void {
    for (const generation of history.generations) this.generations[generation].add(reader);
  }

  /** The readers a key is owed to: the referents, and a main log's depositor. */
  private owedAt(chain: VssChain, at: number, depositor: Hex | null, excluded: Exclusions): Hex[] {
    return [
      ...chain.owed(at, excluded),
      ...(this.log === 'main' && depositor ? [depositor] : []),
    ].sort();
  }

  private checkNewKey(
    chain: VssChain,
    at: number,
    generation: number,
    seals: Hex[],
    depositor: Hex | null,
    excluded: Exclusions
  ): void {
    if (generation !== this.generations.length) throw voided('Generation');
    const owed = this.owedAt(chain, at, depositor, excluded);
    if (seals.length !== owed.length || seals.some((reader, i) => reader !== owed[i])) {
      throw voided('Readers');
    }
  }
}
