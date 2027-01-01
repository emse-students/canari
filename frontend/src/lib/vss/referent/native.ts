/**
 * THE REFERENT'S KEYS LIVE IN THE NATIVE APP, NEVER HERE (`src-tauri/src/commands/vss.rs`).
 *
 * This WebView hands the native side the entries the server served and receives what the screens
 * show; it asks for an act and receives the signed entry to send. A key is read behind the biometric
 * sheet at every entry into the space and dropped when the space is left. The web app has no native
 * side, so the space never opens there: its code is served by the server the design distrusts
 * (docs/wiki/protocols/vss-dossiers.md, "Keys").
 */
import { invoke } from '@tauri-apps/api/core';
import { Log } from '$lib/utils/Log';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { VssError, parseRefusal, type VssRefusalCode } from '../engine';
import type { CaseView, SealedText } from '../lifecycle';

/** A device as the team list shows it. */
interface TeamDevice {
  id: string;
  platform: number;
  /** This phone. */
  mine: boolean;
}

/** A referent in post. */
interface TeamMember {
  account: string;
  root: boolean;
  confirmed: boolean;
  devices: TeamDevice[];
  /** Whom their devices brought in: a removal shows them, and may take them too. */
  coopted: string[];
}

/** An act that takes the root, or two confirmed referents. */
export type StrongAct =
  | { kind: 'add-device'; account: string; device: string; platform: number }
  | { kind: 'remove-referents'; accounts: string[] }
  | { kind: 'succeed-root'; account: string };

/** What a journal entry asked. */
export type JournalAction =
  | { kind: 'genesis'; account: string }
  | { kind: 'add-referent'; account: string; device: string; platform: number }
  | { kind: 'confirm-referent'; account: string }
  | { kind: 'add-own-device'; device: string; platform: number }
  | { kind: 'add-own-web-device'; device: string; platform: number }
  | { kind: 'remove-own-device'; device: string }
  | { kind: 'leave' }
  | { kind: 'publish-form'; hash: string }
  | { kind: 'propose'; act: StrongAct }
  | { kind: 'approve'; proposal: string }
  | { kind: 'withdraw-proposal'; proposal: string }
  | { kind: 'strong'; act: StrongAct };

/** One entry of the journal every referent sees. */
interface JournalLine {
  seq: number;
  /** Null when the device that signed was in post nowhere. */
  account: string | null;
  /** Null when it does not parse. */
  action: JournalAction | null;
  /** The rule it broke, null when it took effect. */
  void: string | null;
}

/** A two-person act waiting for its second signature. */
interface OpenProposal {
  hash: string;
  seq: number;
  proposer: string;
  act: StrongAct;
}

/** The team, judged on this phone from the signed chain. */
export interface TeamView {
  dispositif: string;
  name: string;
  demonstration: boolean;
  creator: string;
  length: number;
  head: string;
  /** The hash of the document published last, null before the first. */
  form: string | null;
  root: string | null;
  me: { device: string; account: string | null };
  referents: TeamMember[];
  proposals: OpenProposal[];
  journal: JournalLine[];
}

/** A reader named by its device, with the account it acts for when it is in post. */
interface DeviceReader {
  device: string;
  account: string | null;
}

/** One dossier as this phone reads it. */
export interface DossierView {
  id: string;
  length: number;
  form: string;
  excluded: string[];
  readers: string[];
  owed: DeviceReader[];
  /** The readers this phone still owes keys it holds: the handover left to do. */
  admissions: DeviceReader[];
  needsRekey: boolean;
  holdsKey: boolean;
  untoldFaults: number[];
  arrivals: { seq: number; account: string }[];
  forked: boolean;
  /** The report, then the messages and the texts of consents and exports; `text` null when it does not open here. */
  texts: SealedText[];
  /** Where the dossier stands, judged from its signed log. */
  case: CaseView;
}

/** What a log owes from this phone: a new key, a faulty seal told, a newcomer's keys. */
export interface OwedView {
  needsRekey: boolean;
  untoldFaults: number[];
  admissions: DeviceReader[];
}

/** A dossier's notes as this phone judges them (`notes_view` in the core). */
export interface NotesView extends OwedView {
  length: number;
  /** Whether anybody wrote a note yet: the first one opens the notes. */
  open: boolean;
  holdsKey: boolean;
  forked: boolean;
  /** The notes; `text` null when it does not open here. */
  texts: { seq: number; account: string | null; text: string | null }[];
}

/** A log set against the one this phone holds. */
export interface Synced<T> {
  view: T;
  /** What the server lost and this phone still holds. */
  giveBack: string[];
}

/** An act on the team, as the native side reads it. Cards are the base64 a screen showed. */
export type TeamAct =
  | { kind: 'add-referent'; card: string }
  | { kind: 'confirm-referent'; account: string }
  | { kind: 'add-own-device'; card: string }
  /** A PC's card as `pcOffer` returned it: wire type 12, the only road a PC is admitted by. */
  | { kind: 'add-own-web-device'; card: string }
  | { kind: 'remove-own-device'; device: string }
  | { kind: 'leave' }
  | { kind: 'publish-form'; hash: string }
  | { kind: 'propose' | 'strong'; act: StrongActRequest }
  /** Approving a phone proposed for a colleague takes ITS card, scanned by the approver too. */
  | { kind: 'approve'; proposal: string; card?: string }
  | { kind: 'withdraw-proposal'; proposal: string };

/** A strong act as the native side reads it: a new phone comes as its scanned card. */
export type StrongActRequest =
  | { kind: 'add-device'; card: string }
  | { kind: 'remove-referents'; accounts: string[] }
  | { kind: 'succeed-root'; account: string };

/** What may be written in a dossier. */
export type DossierAct =
  | { kind: 'message'; text: string }
  | { kind: 'admit'; device: string }
  | { kind: 'rekey' }
  | { kind: 'seal-fault'; generation: number }
  | { kind: 'take-charge' }
  | { kind: 'close'; years: number }
  | { kind: 'reopen' }
  | { kind: 'extend-retention'; years: number }
  /** One export of the dossier, written once it was made; `text` says what it covers. */
  | { kind: 'export-record'; text: string };

/** The native side's own refusals, beside the core's (`VssError::code`). */
const NATIVE_CODES: ReadonlySet<string> = new Set([
  'malformed',
  'update-required',
  'broken-chain',
  'chain-behind',
  'refused',
  'seal-fault',
  'rekey-first',
  'would-be-void',
  'randomness',
  'diverged',
  'locked',
  'phone-only',
  'dismissed',
  'key-absent',
  'device-mismatch',
  'not-the-scanned-chain',
  'not-anchored',
  'keystore-unreadable',
  'device-unsecured',
]);

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!isTauriRuntime()) throw new VssError('phone-only');
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    // The native side rejects with a bare code, or with a sentence for a failure it did not name.
    // Only the void refusal carries a rule after a colon; any other string is read whole.
    if (typeof e === 'string') {
      const { code, reason } = e.startsWith('would-be-void:')
        ? parseRefusal(e)
        : { code: e, reason: undefined };
      if (NATIVE_CODES.has(code)) throw new VssError(code as VssRefusalCode, reason);
    }
    Log.d('VSS', `${command} failed: ${String(e)}`);
    throw e instanceof Error ? e : new Error(String(e));
  }
}

/** The text of the biometric sheet, in the app's language: the native side has no catalogue. */
export interface UnlockPrompt {
  title: string;
  subtitle: string;
  cancelTitle: string;
  reason: string;
}

/** Opens the space: the key read behind the biometric sheet, or minted on the first visit. */
export const unlock = (account: string, prompt: UnlockPrompt) =>
  call<{ device: string; created: boolean }>('vss_referent_unlock', { account, prompt });

/** Leaves the space: the key is dropped from memory. */
export const lock = () => call<void>('vss_referent_lock');

/** What this phone shows the referent who adds it. */
export const cardOf = (dispositif: string) => call<string>('vss_referent_card', { dispositif });

/** Reads a scanned card before anything is signed. */
export const readCard = (dispositif: string, card: string) =>
  call<{ account: string; device: string; platform: number }>('vss_referent_read_card', {
    dispositif,
    card,
  });

/** Records the head scanned from the referent who coopts this phone. */
export const expectHead = (dispositif: string, length: number, hash: string) =>
  call<void>('vss_referent_expect', { dispositif, length, hash });

/** The root's first entry. */
export const writeGenesis = (
  dispositif: string,
  name: string,
  demonstration: boolean,
  creator: string
) => call<string>('vss_referent_genesis', { dispositif, name, demonstration, creator });

/** The served chain set against the one held. */
export const syncTeam = (dispositif: string, entries: string[]) =>
  call<Synced<TeamView>>('vss_referent_chain', { dispositif, entries });

/** An act on the team, judged on the chain held. */
export const writeTeamAct = (dispositif: string, action: TeamAct) =>
  call<string>('vss_referent_chain_write', { dispositif, action });

/** A served dossier log set against the one held, read with this phone's keys. */
export const syncDossier = (dispositif: string, dossier: string, entries: string[]) =>
  call<Synced<DossierView>>('vss_referent_dossier', { dispositif, dossier, entries });

/** Writes in a dossier, judged on the logs held. */
export const writeDossierAct = (dispositif: string, dossier: string, action: DossierAct) =>
  call<string>('vss_referent_dossier_write', { dispositif, dossier, action });

/**
 * Which of `keys` (base64, published for `device` of `account`) signed the report's claim to be theirs,
 * judged on the log held; null when none did.
 */
export const identityKey = (
  dispositif: string,
  dossier: string,
  claim: { account: string; device: string; signature: string },
  keys: string[]
) => call<string | null>('vss_referent_identity', { dispositif, dossier, ...claim, keys });

/** A dossier's notes as served, set against the ones held. The dossier is read first. */
export const syncNotes = (dispositif: string, dossier: string, entries: string[]) =>
  call<Synced<NotesView>>('vss_referent_notes', { dispositif, dossier, entries });

/** Writes in a dossier's notes, judged on the logs held: the first note opens them. */
export const writeNotesAct = (dispositif: string, dossier: string, action: DossierAct) =>
  call<string>('vss_referent_notes_write', { dispositif, dossier, action });

/** The schemes (as hex) this phone holds something of. */
export const heldSchemes = (account: string) =>
  call<string[]>('vss_referent_held_schemes', { account });

/** Wipes what this phone holds of one scheme the server answered `retired-scheme` for. */
export const forgetScheme = (account: string, dispositif: string) =>
  call<void>('vss_referent_forget_scheme', { account, dispositif });

/** Wipes this phone's VSS data for `account`: the key, then what it remembers. */
export const forget = (account: string) => call<void>('vss_referent_forget', { account });

/**
 * Notes `note` in the scheme's forget ledger (durably, BEFORE the confirmation that may settle them) and
 * answers the whole ledger: the dossiers a confirmation may have settled and this phone has not yet dropped.
 */
export const forgetLedger = (dispositif: string, note: string[]) =>
  call<string[]>('vss_referent_forget_ledger', { dispositif, note });

/**
 * Drops the log and the notes of `dropping` (the ids the server CONFIRMED it settled, or a read answered
 * gone), and takes them and `releasing` (kept: not settled) off the ledger once the files are gone.
 */
export const dropDossiers = (dispositif: string, dropping: string[], releasing: string[]) =>
  call<number>('vss_referent_drop_dossiers', { dispositif, dropping, releasing });

/** What the phone learns from a PC's QR once every check passed (the card's own text is never shown). */
export interface PcOffer {
  dispositif: string;
  /** The mailbox address, hex. */
  address: string;
  /** The card as the `add-own-web-device` act takes it. */
  card: string;
  /** The PC's device id, hex. */
  pc: string;
}

/**
 * Reads the QR a PC shows with every check of the design: a PC card (never a plain one), platform `web`,
 * THIS account, and one of the schemes this phone serves (`serves`, hex ids). The pairing secret `s`
 * stays on the native side, with the offer, until the anchor is sealed.
 */
export const pcOffer = (text: string, serves: string[]) =>
  call<PcOffer>('vss_referent_pc_offer', { text, serves });

/**
 * Seals the head of the chain this phone HOLDS for the pending PC (`pc`, hex, must be the offer's) under its
 * `s`; the message to post, base64. The native side refuses unless that chain admits the PC.
 */
export const pcAnchor = (pc: string) => call<string>('vss_referent_pc_anchor', { pc });
