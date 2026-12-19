import { loadMlsWasmModule, type MlsWasmBindings } from '$lib/mls-client/mlsWasmLoader';

/**
 * The refusals of the rules' core (`mls-core/src/vss/mod.rs`, `VssError::code`), and those of this side:
 * - `untrusted`: a scheme no pin vouches for that is no demonstration;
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
 * - `attachment-not-same`: the file picked to finish a send is not the one the report names.
 */
export type VssRefusalCode =
  | 'malformed'
  | 'update-required'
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
  | 'keystore-unreadable'
  | 'device-unsecured'
  | 'attachment-too-large'
  | 'too-many-files'
  | 'attachment-lost'
  | 'attachment-broken'
  | 'attachment-not-cleanable'
  | 'attachment-not-same';

/** A refusal decided on this device, carried as a code. */
export class VssError extends Error {
  constructor(readonly code: VssRefusalCode) {
    super(`reporting scheme: ${code}`);
    this.name = 'VssError';
  }
}

/** Runs a call into the core, whose refusals cross as bare codes, and types them here. */
export function judged<T>(run: () => T): T {
  try {
    return run();
  } catch (e) {
    throw typeof e === 'string' ? new VssError(e as VssRefusalCode) : e;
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
