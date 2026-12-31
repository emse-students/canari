/**
 * The PC's half of the pairing gesture (docs/wiki/protocols/vss-referent-pc.md, "What happens under the
 * QR"): claim the address FIRST, then show the QR, then poll the mailbox until the phone's sealed anchor
 * is believed.
 *
 * **Termination is the server's answer, never a client clock.** The PC stops at the acknowledgement, at
 * the server's `expired` or `none`, or when the caller aborts (the route is left); the 3-second cadence
 * is only how often it asks. On `expired`, `none` after a claim, `replaced-expired` or a taken address
 * the PC DISCARDS `s` and draws a new one, and never claims an old one again.
 *
 * Every collaborator is injected, so the whole decision runs with no network, no timer and no WASM in a
 * test; the page wires the real ones ({@link realPcPairingDeps}).
 */
import { Log } from '$lib/utils/Log';
import { VssError } from '../engine';
import type { ClaimOutcome, MailboxRead } from './pairingMailbox';

/** How often the PC asks: 20 reads a minute against the server's budget of 60. */
export const PAIRING_POLL_MS = 3000;

/** How many fresh secrets one gesture tries before it gives up on a taken or replaced address. */
export const MAX_ATTEMPTS = 3;

/** The anchor the PC believed: the chain's length and head hash at the admission. */
export interface Anchor {
  length: number;
  hash: string;
}

/** Everything the coordinator touches outside itself. */
export interface PcPairingDeps {
  /** Draws `s`; the coordinator zero-fills its copy once it is no longer needed. */
  newSecret(): Promise<Uint8Array>;
  address(secret: Uint8Array): Promise<string>;
  /** The QR text: the PC's card and `s`. */
  qr(secret: Uint8Array): Promise<string>;
  claim(address: string): Promise<ClaimOutcome>;
  read(address: string): Promise<MailboxRead>;
  ack(address: string): Promise<void>;
  /** The chain's entries as the server serves them now (base64). */
  entries(): Promise<string[]>;
  /** The core's decision: the longest believed head, or a `refused` VssError. */
  choose(secret: Uint8Array, entries: string[], messages: Uint8Array[]): Promise<Anchor>;
  /** Waits one polling interval, ending early when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** Shows the QR (a new one for each secret). */
  show(qr: string): void;
  /**
   * Makes the anchor DURABLE (kept beside the wrapped device) and resolves once it is. Awaited BEFORE the
   * acknowledgement, which makes the server delete the messages: acknowledging first and then failing to
   * keep the anchor would lose the only copy.
   */
  keep(anchor: Anchor): Promise<void>;
}

/** How a pairing ended. `discarded` always means `s` is gone and nothing was kept. */
export type PairingOutcome =
  | { kind: 'anchored'; anchor: Anchor }
  | {
      kind: 'discarded';
      why: 'expired' | 'none' | 'taken' | 'replaced-expired' | 'aborted';
    };

function zero(bytes: Uint8Array): void {
  bytes.fill(0);
}

/**
 * Runs the PC's pairing until it is anchored, discarded or aborted. A transport failure of one read is
 * LOGGED and asked again (a status code is an answer, a failed fetch is not), never read as expiry.
 */
export async function runPcPairing(
  deps: PcPairingDeps,
  signal: AbortSignal
): Promise<PairingOutcome> {
  Log.d('VSS', 'pc pairing: start');
  let last: PairingOutcome = { kind: 'discarded', why: 'taken' };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (signal.aborted) return { kind: 'discarded', why: 'aborted' };
    const secret = await deps.newSecret();
    try {
      const address = await deps.address(secret);
      const claim = await deps.claim(address);
      if (claim !== 'claimed') {
        Log.w('VSS', `pc pairing: claim answered ${claim} - a new secret is drawn`);
        last = { kind: 'discarded', why: claim };
        continue;
      }
      deps.show(await deps.qr(secret));
      const outcome = await poll(deps, secret, address, signal);
      if (outcome.kind === 'anchored' || outcome.why === 'aborted') return outcome;
      Log.w('VSS', `pc pairing: the mailbox says ${outcome.why} - a new secret is drawn`);
      last = outcome;
    } finally {
      zero(secret);
    }
  }
  Log.w('VSS', 'pc pairing: out of attempts');
  return last;
}

async function poll(
  deps: PcPairingDeps,
  secret: Uint8Array,
  address: string,
  signal: AbortSignal
): Promise<PairingOutcome> {
  while (!signal.aborted) {
    let read: MailboxRead | null = null;
    let throttled = false;
    try {
      read = await deps.read(address);
    } catch (e) {
      // A 429 is the server's answer asking for room: wait longer, never hammer it at the usual cadence.
      throttled = (e as { status?: number } | null)?.status === 429;
      Log.w(
        'VSS',
        `pc pairing: a read ${throttled ? 'was throttled, backing off' : 'failed in transport, asked again'}: ${String(e)}`
      );
    }
    if (read && read.state !== 'live') return { kind: 'discarded', why: read.state };
    if (read && read.messages.length > 0) {
      let anchor: Anchor | null = null;
      try {
        anchor = await deps.choose(secret, await deps.entries(), read.messages);
      } catch (e) {
        // Nothing believed YET: a later message may be. `not-anchored` stays until one is.
        if (e instanceof VssError && e.code === 'refused') {
          Log.w('VSS', 'pc pairing: no message believed yet');
        } else {
          Log.w('VSS', `pc pairing: the anchor could not be judged, asked again: ${String(e)}`);
        }
      }
      if (anchor) {
        try {
          await deps.keep(anchor);
        } catch (e) {
          // Not kept: the messages stay on the server (no acknowledgement) and the next read judges them again.
          Log.w('VSS', `pc pairing: the anchor could not be kept, not acknowledged: ${String(e)}`);
          await deps.sleep(PAIRING_POLL_MS, signal);
          continue;
        }
        // The anchor stands whether or not the acknowledgement lands: the mailbox expires on its own.
        await deps.ack(address).catch((e) => {
          Log.w(
            'VSS',
            `pc pairing: the acknowledgement failed, the mailbox will expire: ${String(e)}`
          );
        });
        Log.d('VSS', `pc pairing: anchored at length ${anchor.length}`);
        return { kind: 'anchored', anchor };
      }
    }
    await deps.sleep(throttled ? PAIRING_POLL_MS * 4 : PAIRING_POLL_MS, signal);
  }
  return { kind: 'discarded', why: 'aborted' };
}
