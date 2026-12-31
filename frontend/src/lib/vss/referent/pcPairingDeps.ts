/**
 * The real collaborators of {@link runPcPairing}: the browser core's pairing functions, the mailbox
 * client and the chain as the server serves it. Kept apart so the decision itself has no import of any
 * of them.
 */
import { judged, vssEngine } from '../engine';
import { readScheme } from '../anonymousApi';
import { ackPairing, claimPairing, readPairing } from './pairingMailbox';
import type { PcSpace } from './pcSpace';
import type { Anchor, PcPairingDeps } from './pcPairing';

/** Waits `ms`, ending early (without error) when `signal` aborts. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * The deps for the open `space` of `account`, pairing into scheme `id` (the API's UUID, `hex` its bytes
 * as the rules write them). `show` draws the QR; `keep` makes an anchor durable before the mailbox is
 * acknowledged.
 */
export async function realPcPairingDeps(
  space: PcSpace,
  scheme: { id: string; hex: string; account: string },
  show: (qr: string) => void,
  keep: (anchor: Anchor) => Promise<void>
): Promise<PcPairingDeps> {
  const wasm = await vssEngine();
  const pcId = await space.withDevice((device) => device.id());
  return {
    newSecret: async () => judged(() => wasm.vss_pair_new_secret()),
    address: async (secret) => judged(() => wasm.vss_pair_address(secret)),
    qr: (secret) =>
      space.withDevice((device) =>
        judged(() => wasm.vss_pair_qr(scheme.hex, device.card(scheme.hex, scheme.account), secret))
      ),
    claim: claimPairing,
    read: readPairing,
    ack: ackPairing,
    entries: async () => (await readScheme(scheme.id)).chain,
    choose: async (secret, entries, messages) => {
      const toB64 = (m: Uint8Array) => btoa(String.fromCharCode(...m));
      return judged(
        () =>
          wasm.vss_pair_choose_anchor(
            secret,
            scheme.hex,
            pcId,
            scheme.account,
            entries,
            messages.map(toB64)
          ) as { length: number; hash: string }
      );
    },
    sleep: abortableSleep,
    show,
    keep,
  };
}
