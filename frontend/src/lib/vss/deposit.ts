import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { fromBase64 } from '$lib/utils/hex';
import { Log } from '$lib/utils/Log';
import type { VssCode } from '$lib/wasm/mls_wasm.js';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { accessOf, askChallenge, fileEntry, readLog } from './anonymousApi';
import { encodeReport, type Report } from './content';
import { judged, vssEngine, VssError } from './engine';
import { sha256Hex } from './hash';
import type { Scheme } from './scheme';

/** Nonces tried between two breaths of the screen: a few milliseconds of hashing. */
const TRIES_AT_ONCE = 2000;

/** The dearest work a server asks (`apps/social-service/src/vss/vss-work.ts`): past it, it wants us to hang. */
const MOST_BITS = 24;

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
  if (bits > MOST_BITS) throw new VssError('refused');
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
 * Whether what was sent may have been KEPT though no yes came back: a lost answer, or a 5xx, which our
 * proxy also gives when the service dies just after writing.
 */
export function mayHaveLanded(e: unknown): boolean {
  return (
    isTransportFailure(e) || (e instanceof ApiRefusalError && (e.status >= 500 || e.status === 408))
  );
}

/**
 * Whether the server JUDGED this very report and did not keep it. It looks for the report before any of
 * these, and each stays true for ever, so an earlier attempt whose answer was lost did not land
 * either. A limit or a stale price says nothing of the kind.
 */
function isProvenAbsent(e: unknown): boolean {
  return (
    isStale(e) ||
    (e instanceof ApiRefusalError && (e.code === 'taken' || Boolean(e.code?.startsWith('void:'))))
  );
}

/** A sealed report on its way: the same one is sent as often as needed, and filed once. */
export interface Filing {
  entry: string;
  /** It may be on the server already, so nothing of it can be changed. */
  inDoubt: boolean;
}

/**
 * Pays for a sealed report, files it, and reads it back with its code: a yes nobody checks would let a
 * server, or a portal in front of it, send somebody away with nothing filed. Keeps `filing.inDoubt` true
 * to what is known at every step.
 *
 * A REPORT SEALED UNDER AN OLDER LIST IS REFUSED ({@link isStale}), and the caller shows the new list
 * before sealing again: somebody the depositor never saw would otherwise read it.
 */
export async function fileReport(
  schemeId: string,
  filing: Filing,
  code: VssCode,
  signal?: AbortSignal
): Promise<void> {
  const { entry } = filing;
  const openHash = await sha256Hex(fromBase64(entry) as Uint8Array<ArrayBuffer>);
  for (;;) {
    const { challenge, bits } = await askChallenge(schemeId, openHash);
    const nonce = await work(challenge, bits, signal);
    signal?.throwIfAborted();
    const before = filing.inDoubt;
    filing.inDoubt = true;
    try {
      await fileEntry(schemeId, { entry, challenge, nonce });
      break;
    } catch (e) {
      if (isProvenAbsent(e)) filing.inDoubt = false;
      else if (!mayHaveLanded(e)) filing.inDoubt = before;
      // The price only rises, and to a ceiling that always suffices: this ends.
      if (!(e instanceof ApiRefusalError) || e.code !== 'price-rose') throw e;
      Log.d('VSS', 'the price rose while working, paying again');
    }
  }
  if (!(await isFiled(entry, code))) throw new VssError('dropped');
  filing.inDoubt = false;
}

async function isFiled(entry: string, code: VssCode): Promise<boolean> {
  try {
    return (await readLog(accessOf(code))).entries[0] === entry;
  } catch (e) {
    if (e instanceof ApiRefusalError && e.status === 404) return false;
    throw e;
  }
}
