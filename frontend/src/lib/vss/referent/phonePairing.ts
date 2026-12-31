/**
 * The phone's half of the pairing gesture: scan the PC's QR, judge it, sign the type 12 entry that
 * admits the PC, and post the sealed anchor (docs/wiki/protocols/vss-referent-pc.md, "What happens
 * under the QR"). The keys stay native; this orchestrates and carries no secret but `s`, which it
 * holds for the length of the call.
 *
 * **Claim BEFORE signing**: an address someone else holds (409) never receives a signed device. Nothing
 * here retries a posting with a NEW seal for the same head: the sealed bytes are kept and resent.
 */
import { Log } from '$lib/utils/Log';
import { dispositifUuid, VssError } from '../engine';
import { readScheme } from '../anonymousApi';
import { appendTeamEntry } from './api';
import { claimPairing, postPairing } from './pairingMailbox';
import { pcAnchor, pcOffer, syncTeam, writeTeamAct } from './native';

/** How many times the SAME sealed bytes are posted before the failure is shown. */
export const POST_ATTEMPTS = 3;

/**
 * Adds the PC whose QR `text` is, after the referent confirmed. `serves` are the hex ids of the schemes
 * this phone serves. Throws a {@link VssError}: `refused` or `malformed` for a QR the checks turn away,
 * `refused` also when the address belongs to another account.
 */
export async function addScannedPc(text: string, serves: string[]): Promise<void> {
  Log.d('VSS', 'phone pairing: reading the PC card');
  const offer = await pcOffer(text, serves);
  const claim = await claimPairing(offer.address);
  if (claim === 'taken') {
    Log.w('VSS', 'phone pairing: the address is not ours - nothing is signed');
    throw new VssError('refused');
  }
  // `pcOffer` already refused a scheme this phone does not serve.
  const id = dispositifUuid(offer.dispositif);
  const entry = await writeTeamAct(offer.dispositif, {
    kind: 'add-own-web-device',
    card: offer.card,
  });
  await appendTeamEntry(id, entry);
  // The head the PC will be anchored at is the chain as the SERVER now serves it, judged here.
  const served = await readScheme(id);
  const { view } = await syncTeam(offer.dispositif, served.chain);
  const message = await pcAnchor(offer.dispositif, offer.secret, offer.pc, {
    length: view.length,
    hash: view.head,
  });
  const bytes = Uint8Array.from(atob(message), (c) => c.charCodeAt(0));
  let last: unknown;
  for (let attempt = 1; attempt <= POST_ATTEMPTS; attempt++) {
    try {
      await postPairing(offer.address, bytes);
      Log.d('VSS', 'phone pairing: the PC is admitted and its anchor posted');
      return;
    } catch (e) {
      last = e;
      Log.w('VSS', `phone pairing: posting failed (${attempt}/${POST_ATTEMPTS}): ${String(e)}`);
    }
  }
  throw last;
}
