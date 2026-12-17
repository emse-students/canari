import { loadMlsWasmModule, type MlsWasmBindings } from '$lib/mls-client/mlsWasmLoader';

/**
 * The refusals of the rules' core (`mls-core/src/vss/mod.rs`, `VssError::code`), and two of this side:
 * `untrusted`, a scheme no pin vouches for that is no demonstration, and `document`, a text that is
 * not the one the referents signed.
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
  | 'document';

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
