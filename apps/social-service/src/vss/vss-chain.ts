import { Logger } from '@nestjs/common';
import {
  type Hex,
  Reader,
  SEAL_SUITE,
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
import { type Need, Shares, type Volume } from './vss-room';

/**
 * The referent chain, judged as `frontend/mls-core/src/vss/chain.rs` judges it (read that file for the
 * reasons: this one keeps its names and its order). An entry numbered `s` counts from length `s + 1`.
 */

const CHAIN_LABEL = Buffer.from('canari-vss-chain-v2');
/** The classical format, whose cards carry no post-quantum key. */
const RETIRED_CHAIN_LABEL = Buffer.from('canari-vss-chain-v1');
const DEVICE_LABEL = Buffer.from('canari-vss-device-v2');
const MAX_NAME_BYTES = 200;

/** The `platform` byte of a PC (`PLATFORM_WEB` in Rust): a rule, not a name. Admitted by type 12 alone. */
export const PLATFORM_WEB = 3;

const logger = new Logger('VssChain');

export interface DeviceCard {
  id: Hex;
  sealingKey: Hex;
  platform: number;
  consent: Buffer;
}

type StrongAction =
  | { kind: 'add-device'; account: string; device: DeviceCard }
  | { kind: 'remove-referents'; accounts: string[] }
  | { kind: 'succeed-root'; account: string };

export type ChainAction =
  | {
      kind: 'genesis';
      name: string;
      demonstration: boolean;
      creator: string;
      root: string;
      device: DeviceCard;
    }
  | { kind: 'add-referent'; account: string; device: DeviceCard }
  | { kind: 'confirm-referent'; account: string }
  | { kind: 'add-own-device'; device: DeviceCard }
  | { kind: 'remove-own-device'; id: Hex }
  | { kind: 'leave' }
  | { kind: 'publish-form'; hash: Hex }
  | { kind: 'propose'; action: StrongAction }
  | { kind: 'approve'; proposal: Hex }
  | { kind: 'withdraw-proposal'; proposal: Hex }
  | { kind: 'strong'; action: StrongAction }
  | { kind: 'add-own-web-device'; device: DeviceCard };

function readCard(r: Reader): DeviceCard {
  return { id: r.hex(32), sealingKey: r.sealingKey(), platform: r.u8(), consent: r.take(64) };
}

function readStrong(r: Reader): StrongAction {
  switch (r.u8()) {
    case 1:
      return { kind: 'add-device', account: r.account(), device: readCard(r) };
    case 2:
      return { kind: 'remove-referents', accounts: r.list(5, () => r.account()) };
    case 3:
      return { kind: 'succeed-root', account: r.account() };
    default:
      throw new VssRefusal('update-required');
  }
}

/** Text that is valid UTF-8, or `malformed`. */
function utf8(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new VssRefusal('malformed');
  }
}

function readAction(type: number, r: Reader): ChainAction {
  switch (type) {
    case 1: {
      const name = r.lp();
      if (name.length === 0 || name.length > MAX_NAME_BYTES) throw new VssRefusal('malformed');
      const text = utf8(name);
      const demonstration = r.u8();
      if (demonstration > 1) throw new VssRefusal('malformed');
      return {
        kind: 'genesis',
        name: text,
        demonstration: demonstration === 1,
        creator: r.account(),
        root: r.account(),
        device: readCard(r),
      };
    }
    case 2:
      return { kind: 'add-referent', account: r.account(), device: readCard(r) };
    case 3:
      return { kind: 'confirm-referent', account: r.account() };
    case 4:
      return { kind: 'add-own-device', device: readCard(r) };
    case 5:
      return { kind: 'remove-own-device', id: r.hex(32) };
    case 6:
      return { kind: 'leave' };
    case 7:
      return { kind: 'publish-form', hash: r.hex(32) };
    case 8:
      return { kind: 'propose', action: readStrong(r) };
    case 9:
      return { kind: 'approve', proposal: r.hex(32) };
    case 10:
      return { kind: 'withdraw-proposal', proposal: r.hex(32) };
    case 11:
      return { kind: 'strong', action: readStrong(r) };
    case 12:
      return { kind: 'add-own-web-device', device: readCard(r) };
    default:
      throw new VssRefusal('update-required');
  }
}

/** A span of the chain: from the entry that opened it to the one that closed it, if any. */
interface Span {
  from: number;
  until: number | null;
}

interface Tenure extends Span {
  account: string;
  confirmed: number | null;
}

interface Voucher {
  device: number;
  seq: number;
}

interface Admission extends Span {
  card: DeviceCard;
  tenure: number;
  vouchers: Voucher[];
  own: boolean;
}

interface Proposal {
  hash: Hex;
  seq: number;
  action: StrongAction;
  tenure: number;
  device: number;
  withdrawn: boolean;
}

/** What an act is for, when the chain runs out of room. Leaving is bounded by having come. */
function needOf({ kind }: ChainAction): Need {
  if (kind === 'leave' || kind === 'remove-own-device') return 'owed';
  return kind === 'propose' || kind === 'approve' ? 'paired' : 'ordinary';
}

/** What an entry that stands was. `account` is its author's, in post before it. */
export interface ChainPush {
  author: Hex;
  action: ChainAction;
  account: string | null;
  byRoot: boolean;
  need: Need;
}

/**
 * WHO IS TOLD THAT A PC WAS ADDED (docs/wiki/protocols/vss-referent-pc.md, safeguard 3): every account in
 * post once the entry stands, the referent's own other devices and every colleague, through the neutral
 * "new activity" push (the notice itself is read from the chain, so the push only spares waiting for the
 * space to be opened). Nobody for any other act: an admission of a phone is the scheme's housekeeping.
 */
export function webDeviceNotice(action: ChainAction, chain: VssChain): string[] {
  return action.kind === 'add-own-web-device' ? chain.accountsInPost() : [];
}

/** Whom a depositor keeps out, and the devices they vouch for themselves (`Exclusions` in Rust). */
export interface Exclusions {
  accounts: ReadonlySet<string>;
  kept: ReadonlySet<Hex>;
}

const ended = (span: Span, length: number) =>
  span.from >= length || (span.until !== null && span.until < length);

/**
 * Whether a stored chain is of the classical format: its scheme is dead (no referent holds a post-quantum
 * key), so what reads it for another purpose than serving it must not replay it. Only a demonstration can
 * be one: no app release ever pinned a real scheme before the format changed.
 */
export function isRetiredChain(entries: Buffer[]): boolean {
  const first = entries[0];
  return !!first && first.subarray(0, RETIRED_PREFIX.length).equals(RETIRED_PREFIX);
}

/** `lp(label)` of the classical format, as its first entry starts. */
export const RETIRED_PREFIX = lp(RETIRED_CHAIN_LABEL);

/** A replayed referent chain. */
export class VssChain {
  private readonly hashes: Hex[] = [];
  private readonly tenures: Tenure[] = [];
  private readonly devices: Admission[] = [];
  private readonly byId = new Map<Hex, number>();
  private readonly roots: { seq: number; account: string }[] = [];
  private readonly proposals: Proposal[] = [];
  private lastStrong: number | null = null;
  private readonly shares = new Shares();
  form: Hex | null = null;

  constructor(private readonly dispositif: Hex) {}

  /** Rebuilds the state from stored entries, whose signatures were checked when they came in. */
  static stored(dispositif: Hex, entries: Buffer[]): VssChain {
    const chain = new VssChain(dispositif);
    for (const entry of entries) chain.push(entry, true);
    return chain;
  }

  get length(): number {
    return this.hashes.length;
  }

  get head(): Hex {
    return this.hashes[this.length - 1] ?? ZERO_HASH;
  }

  /**
   * Appends one entry and says what it did. Throws a {@link VssRefusal} otherwise. A VOID entry
   * still takes its place in the hash chain, as in Rust, so a caller that refuses it drops the state.
   */
  push(entry: Buffer, signatureChecked = false): ChainPush {
    const { body, signature } = splitEntry(entry);
    const r = new Reader(body);
    const label = r.lp();
    if (label.equals(RETIRED_CHAIN_LABEL)) throw new VssRefusal('retired-format');
    if (!label.equals(CHAIN_LABEL)) throw new VssRefusal('update-required');
    const follows = [
      r.hex(16) === this.dispositif,
      r.u32() === this.length,
      r.hex(32) === this.head,
    ].every(Boolean);
    if (!follows) throw new VssRefusal('broken-chain');
    const author = r.hex(32);
    const type = r.u8();
    const payload = r.lp();
    r.finish();
    const hash = sha256(entry);
    try {
      const action = readPayload(payload, (p) => readAction(type, p));
      if (!signatureChecked && !verifies(author, body, signature)) throw voided('Signature');
      const account = this.accountAt(author, this.length);
      const byRoot = action.kind === 'genesis' || account === this.rootAt(this.length);
      this.apply(author, action, hash);
      this.hashes.push(hash);
      const need = needOf(action);
      if (account !== null && !byRoot && need !== 'owed') this.shares.add(account, entry.length);
      return { author, action, account, byRoot, need };
    } catch (e) {
      if (e instanceof VssRefusal && e.code.startsWith('void:')) this.hashes.push(hash);
      throw e;
    }
  }

  private apply(author: Hex, action: ChainAction, hash: Hex): void {
    const seq = this.length;
    if (action.kind === 'genesis') {
      if (seq !== 0) throw voided('Subject');
      if (action.device.id !== author) throw voided('Author');
      this.checkNewDevice(action.root, action.device, false);
      this.admit(action.device, this.openTenure(action.root, seq), [], true);
      this.roots.push({ seq, account: action.root });
      return;
    }
    const device = this.activeDevice(author, seq);
    if (device === null) throw voided('Author');
    const tenure = this.devices[device].tenure;
    const { account } = this.tenures[tenure];
    const isRoot = this.rootAt(seq) === account;
    const me: Voucher = { device, seq };
    // A PC reads and works and never governs: whatever it signs in the chain is void.
    if (this.devices[device].card.platform === PLATFORM_WEB) {
      logger.warn(`entry ${seq}: a web device signed a chain entry - void`);
      throw voided('Authority');
    }
    switch (action.kind) {
      case 'add-referent': {
        if (this.tenureAt(action.account, seq) !== null) throw voided('Subject');
        this.checkNewDevice(action.account, action.device, false);
        const opened = this.openTenure(action.account, isRoot ? seq : null);
        this.admit(action.device, opened, [me], true);
        return;
      }
      case 'confirm-referent': {
        if (!isRoot) throw voided('Authority');
        const who = this.tenureAt(action.account, seq);
        if (who === null) throw voided('Subject');
        this.tenures[who].confirmed ??= seq;
        for (const d of this.devices) {
          const own = d.own && d.vouchers.length > 0;
          if (d.tenure === who && own && d.until === null) d.vouchers.push(me);
        }
        return;
      }
      case 'add-own-device':
        this.checkNewDevice(account, action.device, false);
        this.admit(action.device, tenure, [me], this.devices[device].own);
        return;
      case 'add-own-web-device':
        this.checkNewDevice(account, action.device, true);
        this.admit(action.device, tenure, [me], this.devices[device].own);
        return;
      case 'remove-own-device': {
        const target = this.activeDevice(action.id, seq);
        if (target === null) throw voided('Subject');
        if (this.devices[target].tenure !== tenure) throw voided('Authority');
        const mine = this.devices.filter((d) => d.tenure === tenure && !ended(d, seq));
        // A PC is no spare: it cannot govern, so the last PHONE of a referent never goes while it remains.
        const phones = mine.filter((d) => d.card.platform !== PLATFORM_WEB).length;
        if (phones < 2 && this.devices[target].card.platform !== PLATFORM_WEB) {
          throw voided('Subject');
        }
        if (mine.length < 2) throw voided('Subject');
        this.devices[target].until = seq;
        return;
      }
      case 'leave':
        if (isRoot) throw voided('Subject');
        this.closeTenure(tenure, seq);
        return;
      case 'publish-form':
        this.form = action.hash;
        return;
      case 'propose':
        if (!this.isConfirmed(tenure, seq)) throw voided('Authority');
        this.proposals.push({ hash, seq, action: action.action, tenure, device, withdrawn: false });
        return;
      case 'withdraw-proposal': {
        const found = this.proposals.find(
          (p) => p.hash === action.proposal && p.tenure === tenure && !p.withdrawn
        );
        if (!found) throw voided('Proposal');
        found.withdrawn = true;
        return;
      }
      case 'approve': {
        if (!this.isConfirmed(tenure, seq)) throw voided('Authority');
        const found = this.proposals.find((p) => p.hash === action.proposal);
        const stands =
          found &&
          !found.withdrawn &&
          this.devices[found.device].until === null &&
          (this.lastStrong === null || this.lastStrong < found.seq) &&
          this.tenures[found.tenure].account !== account;
        if (!stands) throw voided('Proposal');
        this.applyStrong(found.action, [{ device: found.device, seq: found.seq }, me]);
        return;
      }
      case 'strong':
        if (!isRoot) throw voided('Authority');
        this.applyStrong(action.action, [me]);
    }
  }

  private applyStrong(action: StrongAction, vouchers: Voucher[]): void {
    const seq = this.length;
    const inPost = (account: string): number => {
      const tenure = this.tenureAt(account, seq);
      if (tenure === null) throw voided('Subject');
      return tenure;
    };
    switch (action.kind) {
      case 'add-device': {
        const tenure = inPost(action.account);
        this.checkNewDevice(action.account, action.device, false);
        this.admit(action.device, tenure, vouchers, false);
        break;
      }
      case 'remove-referents': {
        const tenures = new Set(action.accounts.map(inPost));
        const root = this.rootAt(seq);
        const refused =
          tenures.size === 0 ||
          tenures.size !== action.accounts.length ||
          action.accounts.some((a) => a === root);
        if (refused) throw voided('Subject');
        for (const tenure of tenures) this.closeTenure(tenure, seq);
        break;
      }
      case 'succeed-root': {
        const tenure = inPost(action.account);
        if (this.rootAt(seq) === action.account) throw voided('Subject');
        this.tenures[tenure].confirmed ??= seq;
        this.roots.push({ seq, account: action.account });
      }
    }
    this.lastStrong = seq;
  }

  private checkNewDevice(account: string, card: DeviceCard, web: boolean): void {
    const message = Buffer.concat([
      lp(DEVICE_LABEL),
      Buffer.from(this.dispositif, 'hex'),
      lp(account),
      Buffer.from(card.id, 'hex'),
      Buffer.from([SEAL_SUITE]),
      Buffer.from(card.sealingKey, 'hex'),
      Buffer.from([card.platform]),
    ]);
    if (
      (card.platform === PLATFORM_WEB) !== web ||
      this.byId.has(card.id) ||
      isDeadKey(card.sealingKey) ||
      !verifies(card.id, message, card.consent)
    ) {
      throw voided('Device');
    }
  }

  private openTenure(account: string, confirmed: number | null): number {
    this.tenures.push({ account, from: this.length, until: null, confirmed });
    return this.tenures.length - 1;
  }

  private admit(card: DeviceCard, tenure: number, vouchers: Voucher[], own: boolean): void {
    this.byId.set(card.id, this.devices.length);
    this.devices.push({ card, tenure, from: this.length, until: null, vouchers, own });
  }

  private closeTenure(tenure: number, seq: number): void {
    this.tenures[tenure].until = seq;
    for (const d of this.devices) if (d.tenure === tenure) d.until ??= seq;
  }

  private tenureAt(account: string, length: number): number | null {
    const at = this.tenures.findIndex((t) => t.account === account && !ended(t, length));
    return at < 0 ? null : at;
  }

  private isConfirmed(tenure: number, length: number): boolean {
    const { confirmed } = this.tenures[tenure];
    return confirmed !== null && confirmed < length;
  }

  private activeDevice(id: Hex, length: number): number | null {
    const at = this.byId.get(id);
    return at === undefined || ended(this.devices[at], length) ? null : at;
  }

  private blocked(
    device: number,
    length: number,
    excluded: Exclusions,
    known: Map<string, boolean>
  ): boolean {
    const key = `${device}:${length}`;
    const seen = known.get(key);
    if (seen !== undefined) return seen;
    const { card, tenure, vouchers } = this.devices[device];
    const standing = vouchers.filter((v) => v.seq < length);
    const answer =
      excluded.accounts.has(this.tenures[tenure].account) ||
      (!excluded.kept.has(card.id) &&
        standing.length > 0 &&
        standing.every((v) => this.blocked(v.device, v.seq, excluded, known)));
    known.set(key, answer);
    return answer;
  }

  /** Whether a depositor may keep these devices: all in post at `length`, none of an excluded account. */
  mayKeep(length: number, kept: Hex[], { accounts }: Exclusions): boolean {
    return kept.every((id) => {
      const account = this.accountAt(id, length);
      return account !== null && !accounts.has(account);
    });
  }

  /** The account whose phone the last entry admitted, however it did. */
  get joined(): string | null {
    const last = this.devices[this.devices.length - 1];
    return last?.from === this.length - 1 ? this.tenures[last.tenure].account : null;
  }

  /** How many phones ever acted for an account, whoever added them, its departures included. A PC is no phone. */
  phonesOf(account: string): number {
    return this.devices.filter(
      (d) => this.tenures[d.tenure].account === account && d.card.platform !== PLATFORM_WEB
    ).length;
  }

  /** How many PCs ever acted for an account, its departures included: its own small cap, apart from the phones. */
  pcsOf(account: string): number {
    return this.devices.filter(
      (d) => this.tenures[d.tenure].account === account && d.card.platform === PLATFORM_WEB
    ).length;
  }

  /** The referent devices a dossier is owed to at `length`, sorted. */
  owed(length: number, excluded: Exclusions): Hex[] {
    const known = new Map<string, boolean>();
    return this.devices
      .filter((d, i) => !ended(d, length) && !this.blocked(i, length, excluded, known))
      .map((d) => d.card.id)
      .sort();
  }

  /** The account a device acts for at `length`, when it is in post. */
  accountAt(device: Hex, length: number): string | null {
    const at = this.activeDevice(device, length);
    return at === null ? null : this.tenures[this.devices[at].tenure].account;
  }

  /** What an account wrote while it was not root, its departures aside. */
  writtenBy(account: string): Volume {
    return this.shares.of(account);
  }

  rootAt(length: number): string | null {
    return this.roots.filter((r) => r.seq < length).pop()?.account ?? null;
  }

  /** Every device in post now, whoever's: the ones a destroyed dossier may still be owed to. */
  inPost(): Hex[] {
    return this.devices.filter((d) => !ended(d, this.length)).map((d) => d.card.id);
  }

  /** Every account in post now, sorted: whom the news of a PC's admission is told to. */
  accountsInPost(): string[] {
    return [
      ...new Set(
        this.devices
          .filter((d) => !ended(d, this.length))
          .map((d) => this.tenures[d.tenure].account)
      ),
    ].sort();
  }

  /** The devices through which an account is in post now. */
  devicesOf(account: string): Hex[] {
    return this.devices
      .filter((d) => !ended(d, this.length) && this.tenures[d.tenure].account === account)
      .map((d) => d.card.id);
  }

  /** Whether a head is a point of this chain; null when it is longer than what is held. */
  contains(length: number, hash: Hex): boolean | null {
    if (length > this.length) return null;
    return length > 0 && this.hashes[length - 1] === hash;
  }
}
