/**
 * The phone's half of the pairing gesture: scan the PC's QR, judge it, sign the type 12 entry that
 * admits the PC, and post the sealed anchor (docs/wiki/protocols/vss-referent-pc.md, "What happens
 * under the QR"). The keys AND `s` stay native; this only orchestrates.
 *
 * **Sign ONLY into a live claim, and NEVER open one**: the phone only LOOKS for the PC's claim (`joinPairing`, a
 * read that inserts nothing) and signs only when it stands. A stale QR finds nothing, however often it is scanned,
 * and signs nothing, because a device admitted with no PC to anchor is refused forever by the chain.
 *
 * **Every step may be repeated**: a PC this phone already admitted (read from the synced chain) is never
 * signed again, only sealed and posted; within ONE call the sealed bytes are kept and resent, never re-sealed
 * (a rescan is a new call: it seals again with a fresh nonce, which the key allows because the nonce is fresh);
 * a mailbox ANSWER (403, 404, 409, 429) stops the retries, only a transport failure repeats.
 */
import { Log } from '$lib/utils/Log';
import { dispositifUuid, VssError } from '../engine';
import { readScheme } from '../anonymousApi';
import { appendTeamEntry, restoreTeamEntries } from './api';
import { isMailboxAnswer, joinPairing, postPairing } from './pairingMailbox';
import { pcAnchor, pcOffer, syncTeam, writeTeamAct, type TeamView } from './native';

/** How many times the SAME sealed bytes are posted before the failure is shown. */
export const POST_ATTEMPTS = 3;

/** The chain as the server serves it, judged here; what the server lost and this phone holds is handed back. */
async function syncedTeam(id: string, hex: string): Promise<TeamView> {
  const served = await readScheme(id);
  const { view, giveBack } = await syncTeam(hex, served.chain);
  if (giveBack.length > 0) {
    Log.w('VSS', `phone pairing: handing back ${giveBack.length} chain entries the server lost`);
    await restoreTeamEntries(id, giveBack);
  }
  return view;
}

/** Whether the team in post holds the PC `pc` (hex id). */
const admits = (view: TeamView, pc: string): boolean =>
  view.referents.some((r) => r.devices.some((d) => d.id === pc));

/**
 * Adds the PC whose QR `text` is, after the referent confirmed. `serves` are the hex ids of the schemes
 * this phone serves. Throws a {@link VssError}: `refused` or `malformed` for a QR the checks turn away,
 * and `refused` when no live claim stands (nothing is signed).
 */
export async function addScannedPc(text: string, serves: string[]): Promise<void> {
  Log.d('VSS', 'phone pairing: reading the PC card');
  const offer = await pcOffer(text, serves);
  if (!(await joinPairing(offer.address))) {
    Log.w('VSS', 'phone pairing: no PC is waiting at this address - nothing is signed');
    throw new VssError('refused');
  }
  // `pcOffer` already refused a scheme this phone does not serve.
  const id = dispositifUuid(offer.dispositif);
  let view = await syncedTeam(id, offer.dispositif);
  if (admits(view, offer.pc)) {
    Log.d('VSS', 'phone pairing: this PC is already admitted, only the anchor is posted');
  } else {
    const entry = await writeTeamAct(offer.dispositif, {
      kind: 'add-own-web-device',
      card: offer.card,
    });
    await appendTeamEntry(id, entry);
    view = await syncedTeam(id, offer.dispositif);
    if (!admits(view, offer.pc)) {
      Log.w(
        'VSS',
        'phone pairing: the chain does not admit the PC after the append - nothing sealed'
      );
      throw new VssError('refused');
    }
  }
  const message = await pcAnchor(offer.pc);
  const bytes = Uint8Array.from(atob(message), (c) => c.charCodeAt(0));
  let last: unknown;
  for (let attempt = 1; attempt <= POST_ATTEMPTS; attempt++) {
    try {
      await postPairing(offer.address, bytes);
      Log.d('VSS', 'phone pairing: the PC is admitted and its anchor posted');
      return;
    } catch (e) {
      last = e;
      if (isMailboxAnswer(e)) {
        Log.w('VSS', `phone pairing: the mailbox answered, no retry: ${String(e)}`);
        break;
      }
      Log.w('VSS', `phone pairing: posting failed (${attempt}/${POST_ATTEMPTS}): ${String(e)}`);
    }
  }
  throw last;
}
