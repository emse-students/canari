import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { fromBase64 } from '$lib/utils/hex';
import { Log } from '$lib/utils/Log';
import type { VssCode } from '$lib/wasm/mls_wasm.js';
import { askChallenge, fileEntry } from './anonymousApi';
import { encodeReport, type Report } from './content';
import { judged, vssEngine, VssError } from './engine';
import { sha256Hex } from './hash';
import type { Scheme } from './scheme';

/** Nonces tried between two breaths of the screen: a few milliseconds of hashing. */
const TRIES_AT_ONCE = 2000;

/** The choices that decide who reads a report. */
export interface Readership {
  /** Accounts kept out, for ever. */
  excluded: string[];
  /** Phones an exclusion would block and the depositor was shown and trusts. */
  kept: string[];
}

/** Seals a report to the referents of `scheme`, once. What it returns can be sent as often as needed. */
export async function sealReport(
  scheme: Scheme,
  code: VssCode,
  report: Report,
  { excluded, kept }: Readership
): Promise<string> {
  const { form } = scheme;
  if (!form) throw new VssError('document');
  const engine = await vssEngine();
  return judged(() =>
    engine.vss_open_report(scheme.referents, code, form.hash, excluded, kept, encodeReport(report))
  );
}

/** Lets the screen draw and answer before going on. A message, not a timer: a hidden tab slows timers. */
function breathe(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

async function work(challenge: string, bits: number, signal?: AbortSignal): Promise<string> {
  const engine = await vssEngine();
  for (let from = 0; ; from += TRIES_AT_ONCE) {
    signal?.throwIfAborted();
    const nonce = judged(() => engine.vss_solve(challenge, bits, from, TRIES_AT_ONCE));
    if (nonce !== undefined) return nonce;
    await breathe();
  }
}

/** Whether the server refused because its list of referents is not the one a thing was sealed under. */
export function isStale(e: unknown): boolean {
  return e instanceof ApiRefusalError && (e.code === 'broken-chain' || e.code === 'chain-behind');
}

/**
 * Pays for a sealed report and files it. The same one may be sent again after a lost answer: it is
 * filed once.
 *
 * A REPORT SEALED UNDER AN OLDER LIST IS REFUSED ({@link isStale}), and the caller shows the new list
 * before sealing again: somebody the depositor never saw would otherwise read it.
 */
export async function fileReport(
  schemeId: string,
  entry: string,
  signal?: AbortSignal
): Promise<void> {
  const openHash = await sha256Hex(fromBase64(entry) as Uint8Array<ArrayBuffer>);
  for (;;) {
    const { challenge, bits } = await askChallenge(schemeId, openHash);
    const nonce = await work(challenge, bits, signal);
    try {
      await fileEntry(schemeId, { entry, challenge, nonce });
      return;
    } catch (e) {
      // The price only rises, and to a ceiling that always suffices: this ends.
      if (!(e instanceof ApiRefusalError) || e.code !== 'price-rose') throw e;
      Log.d('VSS', 'the price rose while working, paying again');
    }
  }
}
