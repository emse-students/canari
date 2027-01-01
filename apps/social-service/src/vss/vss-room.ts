/**
 * HOW MUCH A LOG TAKES, and for what. Unlike the rules of `vss-chain.ts` and `vss-dossier.ts`, these are
 * the server's own and no app relies on them: an entry refused here is only not stored.
 *
 * A single wall would be a weapon: whoever reaches it first silences everybody. So ordinary entries stop
 * early and each writer has a share of them, and what is left is kept for what must ALWAYS go through,
 * the removal of a referent above all. The shares are counted from the log itself, never over a clock.
 */

const MIB = 1024 * 1024;

export interface Volume {
  entries: number;
  bytes: number;
}

/** Entries of a chain. No human use comes near it. */
const CHAIN_ENTRIES = 2000;
/** The end only the root writes, then the part kept for two-person acts. */
const CHAIN_WITHOUT_ROOT = 1600;
const CHAIN_ORDINARY = 1200;
const CHAIN_SHARE: Volume = { entries: 150, bytes: MIB / 4 };
/**
 * Phones of one account over its whole life, whoever added them: each one come and gone costs every dossier
 * two entries nobody may refuse. The root may add more, so nobody is locked out by a colleague.
 */
const PHONES = 20;
/**
 * PCs of one account over its whole life (docs/wiki/protocols/vss-referent-pc.md): a PC is no phone and does not
 * count in {@link PHONES}, but each one come and gone still costs the dossiers entries, so it has its own cap.
 */
const PCS = 5;

/**
 * The byte walls of a dossier are sized for post-quantum seals, 1201 bytes per reader of a new key and
 * 1173 bytes per past generation handed to a newcomer (docs/wiki/protocols/vss-sealing.md). A new key
 * over a reader who left is `forced`: no wall applies to that entry. Each departure therefore adds about
 * readers x 1201 bytes per dossier, bounded by the room of the chain for removals and re-adds.
 */
const DOSSIER: Volume = { entries: 2000, bytes: 48 * MIB };
/** Past this only the depositor writes: an exclusion must always go through. */
const DOSSIER_TEAM: Volume = { entries: 1800, bytes: 44 * MIB };
/** The depositor's own messages stop here, so they never spend the room of an exclusion. */
const DOSSIER_TALK: Volume = { entries: 1950, bytes: 46 * MIB };
/** What the referents may say, all together. It never counts against the depositor. */
const TALK_TEAM: Volume = { entries: 1400, bytes: 4 * MIB };
/** One writer, however many phones they have. A new follow-up code starts again. */
const TALK_SHARE: Volume = { entries: 700, bytes: 2 * MIB };
/**
 * A dossier's notes: a log of their own, which never spends the main log's room. Past `NOTES_TALK` only
 * what is owed goes through (a new key after an exclusion above all), and each referent has a share.
 */
const NOTES: Volume = { entries: 2000, bytes: 48 * MIB };
const NOTES_TALK: Volume = { entries: 1800, bytes: 44 * MIB };
const NOTES_SHARE: Volume = { entries: 700, bytes: 4 * MIB };
/** Faults told and repaired, apart: a full talk must not stop a repair, nor repairs go round for ever. */
const REPAIR_SHARE = 50;

/**
 * What an entry is for. `forced` is a new key over a reader who left (a stolen phone): it is never refused,
 * and cannot be repeated without another departure, which the chain or an exclusion must record first.
 * `ordinary` waits its turn; `paired` is one of a two-person act; `repair` follows a
 * false seal; `owed` hands over or shrinks who is in; `idle` changes nothing and is refused outright.
 */
export type Need = 'ordinary' | 'paired' | 'repair' | 'owed' | 'forced' | 'idle';

/** Counts what each writer has used of a log. */
export class Shares {
  private readonly by = new Map<string, Volume>();
  readonly total: Volume = { entries: 0, bytes: 0 };

  add(writer: string, bytes: number): void {
    const mine = this.of(writer);
    for (const volume of [mine, this.total]) {
      volume.entries++;
      volume.bytes += bytes;
    }
    this.by.set(writer, mine);
  }

  of(writer: string): Volume {
    return this.by.get(writer) ?? { entries: 0, bytes: 0 };
  }
}

const fits = (used: Volume, limit: Volume) =>
  used.entries <= limit.entries && used.bytes <= limit.bytes;

/** Whether a chain that now has `length` entries, the last one included, may keep that one. */
export function chainTakes(need: Need, byRoot: boolean, length: number, mine: Volume): boolean {
  if (need === 'owed' || byRoot) return length <= CHAIN_ENTRIES;
  const wall = need === 'paired' ? CHAIN_WITHOUT_ROOT : CHAIN_ORDINARY;
  return length <= wall && fits(mine, CHAIN_SHARE);
}

/** Whether an account may have had that many phones, the last one included. */
export const takesPhone = (ever: number): boolean => ever <= PHONES;

/** Whether an account may have had that many PCs, the last one included. */
export const takesPc = (ever: number): boolean => ever <= PCS;

/** A dossier as its last entry leaves it, that entry included. */
export interface DossierRoom {
  need: Need;
  byDepositor: boolean;
  log: Volume;
  /** What this writer has used for this need. */
  mine: Volume;
  /** What the referents have said. */
  team: Volume;
}

/** Whether a dossier may keep its last entry. */
export function dossierTakes({ need, byDepositor, log, mine, team }: DossierRoom): boolean {
  if (need === 'forced') return true;
  if (!fits(log, byDepositor ? DOSSIER : DOSSIER_TEAM)) return false;
  if (need === 'repair') return mine.entries <= REPAIR_SHARE;
  if (need === 'ordinary') {
    return (
      fits(mine, TALK_SHARE) && (byDepositor ? fits(log, DOSSIER_TALK) : fits(team, TALK_TEAM))
    );
  }
  return need === 'owed';
}

/** Whether a dossier's notes may keep their last entry. */
export function notesTakes({ need, log, mine }: DossierRoom): boolean {
  if (need === 'forced') return true;
  if (!fits(log, NOTES)) return false;
  if (need === 'repair') return mine.entries <= REPAIR_SHARE;
  if (need === 'ordinary') return fits(mine, NOTES_SHARE) && fits(log, NOTES_TALK);
  return need === 'owed';
}
