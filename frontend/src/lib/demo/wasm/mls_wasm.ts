/**
 * Stand-in for the generated `mls_wasm.js` (`bun run generate`, which needs Rust and wasm-pack) in a
 * DEMO build. The demo has no cryptography: its MLS service is fictional (`DemoMlsService`), so
 * reaching a function here means a screen asked for real crypto, and it says so instead of
 * answering with something that looks real.
 */
import { demoUnavailable } from '../demoUnavailable';

/** The `init` the loaders call: accepts anything and does nothing. */
export default async function init(_input?: unknown): Promise<void> {
  void _input;
}

/** Every engine entry the app reaches by name; each one refuses, loudly. */
export function decrypt_with_key(_key: string, _data: Uint8Array): never {
  return demoUnavailable('mls_wasm.decrypt_with_key');
}

/** The MLS client class: constructing it refuses. */
export class WasmMlsClient {
  constructor() {
    demoUnavailable('WasmMlsClient');
  }
}

/** A dated key package, never produced in a demo. */
export class WasmDatedKeyPackage {
  constructor() {
    demoUnavailable('WasmDatedKeyPackage');
  }
}
