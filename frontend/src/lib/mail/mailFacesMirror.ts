import { invoke } from '@tauri-apps/api/core';
import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';
import { forgetMirroredAvatars } from '$lib/utils/avatarMirror';
import { clearMailSenderMembers } from './mailSenderMembers';
import { Log } from '$lib/utils/Log';

/**
 * THE PAGE'S SIDE OF THE NATIVE NEW-MAIL NOTICE'S FACE (D13,
 * docs/wiki/mail-client.md#the-new-mail-notice-draws-the-senders-face-on-android-2026-12-20).
 *
 * Android's background watcher posts a mail notice with no page alive, so it cannot ask which sender
 * is a Canari member - and it never asks the network (a face is not worth a request: owner,
 * 2026-12-20, "Liste sur le telephone"). So the page writes down, for the native side, the answers
 * its Mail screen ALREADY learned through its one sender lookup (`mailSenderFaces.svelte.ts`): a
 * normalised school address -> the member id, kept by Rust SEALED under the install's key
 * (`commands/mail_faces.rs`), bounded by count and age, erased with the account's native mail state.
 *
 * - NOTHING IS ASKED FOR IT: no lookup and no directory read exists for this; what the screen did not
 *   look up is not in the map, and that sender draws no icon.
 * - ONLY WHAT THE READER MAY SEE: the answers are the server's, which already leave out a member who
 *   blocks the reader and one the reader blocks - the screen's own decision. A block changed HERE
 *   erases the map at once ({@link forgetMailFacesMirror}); the screen asks again and restates what
 *   it may still show.
 * - THE MAP IS ANDROID'S: iOS and the desktop post from the page, which reads its answers in memory.
 *   On iOS only the erasure runs here: the faces mirrored for the banner (mail senders' only,
 *   `mailSenderMembers.ts`) and the banner copies go with the same events.
 * - BEST EFFORT, BUT SAID: a refused write costs the notice an icon, never a mail; it is logged.
 */

/**
 * Serialises the writes and the erasures, so an erasure lands after every write sent before it. A job
 * NEVER rejects (each one catches and says its own failure), so the chain never carries a rejection
 * the next job would have to skip.
 */
let chain: Promise<void> = Promise.resolve();

function enqueue(job: () => Promise<void>): Promise<void> {
  chain = chain.then(job);
  return chain;
}

/**
 * Hands the native side what the lookup just answered: `faces` maps a normalised address to the
 * member id, `removed` lists the addresses it answered "no member" for (a member who blocked the
 * reader on another device, or left: their face must stop being drawn). "Cannot tell" is in neither
 * list: it changes nothing. A no-op off Android, for no signed-in reader, or with nothing to say.
 * Never throws.
 */
export function mirrorMailFaces(
  userId: string | null,
  faces: Record<string, string>,
  removed: readonly string[] = []
): Promise<void> {
  const count = Object.keys(faces).length;
  if (!userId || (count === 0 && removed.length === 0) || !isAndroidTauriRuntime()) {
    return Promise.resolve();
  }
  Log.d(
    'MAIL-FACE',
    `${count} member(s) and ${removed.length} removal(s) handed to the native notice`
  );
  return enqueue(async () => {
    try {
      const out = await invoke<{ outcome: string; held?: number }>('mail_faces_remember', {
        userId,
        faces,
        removed,
      });
      if (out.outcome === 'noKey') {
        Log.w(
          'MAIL-FACE',
          'the install key cannot be read - the native notice map was not written'
        );
      }
    } catch (err) {
      Log.w('MAIL-FACE', `ERROR: the native notice map was not written (${String(err)})`);
    }
  });
}

/**
 * Erases `userId`'s native map: a block changed here, or the account leaves (a chosen sign-out, the
 * account's deletion). Resolves after every write sent before it. A no-op off a phone. Never throws.
 */
export function forgetMailFacesMirror(userId: string | null): Promise<void> {
  const ios = isIosTauriRuntime();
  if (!userId || !(isAndroidTauriRuntime() || ios)) return Promise.resolve();
  if (ios) {
    // The faces mirrored for the banner are forgotten with the file erasure: written again on demand.
    clearMailSenderMembers();
    forgetMirroredAvatars();
  }
  return enqueue(async () => {
    try {
      const removed = await invoke<boolean>('mail_faces_forget', { userId });
      Log.d(
        'MAIL-FACE',
        `the native notice map is erased (${removed ? 'it was there' : 'absent'})`
      );
    } catch (err) {
      Log.w('MAIL-FACE', `ERROR: the native notice map was NOT erased (${String(err)})`);
    }
  });
}
