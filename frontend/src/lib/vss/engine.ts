import { Log } from '$lib/utils/Log';
import VOID_REASON_LIST from './void-reasons.json';
import { loadMlsWasmModule, type MlsWasmBindings } from '$lib/mls-client/mlsWasmLoader';

/**
 * The refusals of the rules' core (`mls-core/src/vss/mod.rs`, `VssError::code`), and those of this side:
 * - `unknown-suite`: a seal or a key of an algorithm this app does not know: it must be updated;
 * - `retired-format`: a scheme of the classical format, whose referents hold no post-quantum key: it
 *   takes no report and shows none, and is created again;
 * - `untrusted`: a chain that is not the one this release pins, or that holds a fault;
 * - `not-pinned`: a scheme that is no demonstration and that this release does not pin yet (its root's
 *   fingerprint ships in a later release): nothing is wrong, it only is not open to this app;
 * - `document`: a text that is not the one the referents signed;
 * - `dropped`: the server said yes, and what was sent is not in the log it serves;
 * - `stuck`: a log still owes the very act just written into it (a referent's upkeep stops there);
 * - `readers-changed`: somebody the screen did not show would read what is about to be sent;
 * - `no-session`: the member who asked to sign is no longer signed in.
 *
 * And those of the referents' native side (`src-tauri/src/commands/vss.rs`):
 * - `diverged`: the server's log differs from the one this phone holds;
 * - `locked`: the space is closed, its key dropped;
 * - `phone-only`: no referent key may live in this build;
 * - `dismissed`: the biometric sheet was closed;
 * - `key-absent`, `device-mismatch`: the keystore no longer holds the device this phone recorded
 *   (`key-absent` only on the keystore's own word that nothing is there);
 * - `keystore-unreadable`: the keystore could not be read now, and the key may well be there;
 * - `device-unsecured`: this phone cannot hold a key bound to its owner's presence (no screen lock;
 *   before Android 11, no fingerprint), so no referent key is minted on it;
 * - `not-the-scanned-chain`: the chain served lacks the head scanned face to face;
 * - `not-anchored`: no head learned outside the server vouches for this chain yet;
 * - `attachment-too-large`, `too-many-files`: a file of a report is over 10 MB, or a sixth one;
 * - `attachment-lost`: a staged file is no longer on this phone (the page was left);
 * - `attachment-broken`: a file does not open under the key its report gives;
 * - `attachment-not-cleanable`: a picture this device cannot re-encode, so not cleaned of its metadata;
 * - `attachment-not-same`: the file picked to finish a send is not the one the report names;
 * - `pc-no-prf`: this browser or authenticator cannot protect a PC's keys (no WebAuthn PRF);
 * - `pc-cancelled`: the passkey prompt was dismissed;
 * - `pc-no-key`: no PC device is held in this browser yet;
 * - `pc-wrong-passkey`: the passkey's output does not open the stored device;
 * - `pc-already-held`: a PC device is already stored here (also the loser of two racing creations);
 * - `pc-unverified`: the authenticator did not verify the user.
 */
export type VssRefusalCode =
  | 'malformed'
  | 'update-required'
  | 'unknown-suite'
  | 'retired-format'
  | 'broken-chain'
  | 'pin-mismatch'
  | 'chain-behind'
  | 'refused'
  | 'seal-fault'
  | 'bad-code'
  | 'rekey-first'
  | 'would-be-void'
  | 'randomness'
  | 'untrusted'
  | 'not-pinned'
  | 'document'
  | 'dropped'
  | 'stuck'
  | 'readers-changed'
  | 'no-session'
  | 'diverged'
  | 'locked'
  | 'phone-only'
  | 'dismissed'
  | 'key-absent'
  | 'device-mismatch'
  | 'not-the-scanned-chain'
  | 'not-anchored'
  | 'pc-no-prf'
  | 'pc-cancelled'
  | 'pc-no-key'
  | 'pc-wrong-passkey'
  | 'pc-already-held'
  | 'pc-unverified'
  | 'keystore-unreadable'
  | 'device-unsecured'
  | 'attachment-too-large'
  | 'too-many-files'
  | 'attachment-lost'
  | 'attachment-broken'
  | 'attachment-not-cleanable'
  | 'attachment-not-same';

/**
 * The rule a `would-be-void` refusal names (the core's `VoidReason`): the act's author is not in post,
 * its object is not in the state it needs, and so on. Unknown from an older core.
 */
export type VoidReason =
  | 'payload'
  | 'signature'
  | 'author'
  | 'authority'
  | 'subject'
  | 'device'
  | 'proposal'
  | 'head'
  | 'generation'
  | 'readers';

/** The core's `VoidReason` names; a Rust test holds this file to `VoidReason::wire_code`. */
const VOID_REASONS: ReadonlySet<string> = new Set<string>(VOID_REASON_LIST);

/** A refusal decided on this device, carried as a code. */
export class VssError extends Error {
  constructor(
    readonly code: VssRefusalCode,
    /** Only for `would-be-void`: the rule that voided the act, when the core said which. */
    readonly reason?: VoidReason
  ) {
    super(`reporting scheme: ${code}${reason ? `:${reason}` : ''}`);
    this.name = 'VssError';
  }
}

/**
 * Splits a code the core or the native side sent: `would-be-void:<rule>` carries the rule that voided
 * the act after a colon, every other code is bare. The part before the colon stays the code every
 * caller tests, so an old core sending the bare code still works.
 */
export function parseRefusal(text: string): { code: string; reason?: VoidReason } {
  const at = text.indexOf(':');
  if (at < 0) return { code: text };
  const code = text.slice(0, at);
  const reason = text.slice(at + 1);
  if (code === 'would-be-void' && VOID_REASONS.has(reason)) {
    return { code, reason: reason as VoidReason };
  }
  // A rule this client does not know is dropped, and said: the act is still known to be void.
  if (code === 'would-be-void') {
    Log.d('VSS', `refusal ${text} carries no known rule, read as ${code}`);
  }
  return { code };
}

/** Runs a call into the core, whose refusals cross as bare codes, and types them here. */
export function judged<T>(run: () => T): T {
  try {
    return run();
  } catch (e) {
    if (typeof e !== 'string') throw e;
    const { code, reason } = parseRefusal(e);
    throw new VssError(code as VssRefusalCode, reason);
  }
}

/** The core, the same WebAssembly module on the web and in the apps, which ship it already. */
export function vssEngine(): Promise<MlsWasmBindings> {
  return loadMlsWasmModule();
}

/** A dispositif's id as the rules sign it: its bytes, where the API writes a UUID. */
export function dispositifHex(id: string): string {
  return id.replaceAll('-', '').toLowerCase();
}

/** The API's UUID of a dispositif whose bytes a scanned code carried. */
export function dispositifUuid(hex: string): string {
  return [8, 4, 4, 4, 12]
    .reduce<{ parts: string[]; at: number }>(
      ({ parts, at }, n) => ({ parts: [...parts, hex.slice(at, at + n)], at: at + n }),
      { parts: [], at: 0 }
    )
    .parts.join('-');
}
