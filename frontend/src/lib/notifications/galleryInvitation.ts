/**
 * THE ONE-TIME INVITATION TO TURN ON "Nouvelles photos de MiGallery" (docs/wiki/migallery-notices.md,
 * "The invitation"; charter principles 1 and 3).
 *
 * The category is OFF by default and stays so. The server flags an account once a MiGallery notice
 * named it while it was opted out, and answers here whether the card is still owed: flagged, not yet
 * answered, and the category still off. ONE answer ends it, accepted or dismissed, remembered on the
 * server - never in `localStorage`, never on a clock - so a new device or a reinstall does not ask again.
 */
import { socialRequest } from '$lib/posts/api';
import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
import {
  askPushPermissionFromSettings,
  pushPermissionGranted,
} from '$lib/services/PushNotificationService';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { Log } from '$lib/utils/Log';

const PATH = '/api/posts/notifications/gallery-invitation';

/** Whether the card is owed to this account. Throws on a failed read (the caller draws no card). */
export async function fetchGalleryInvitation(): Promise<boolean> {
  Log.d('galleryInvitation', 'status read');
  const { invite } = await socialRequest<{ invite: boolean }>(PATH);
  return invite === true;
}

/** Records the answer on the server: the card is never shown again. Throws on a failure. */
export async function answerGalleryInvitation(): Promise<void> {
  Log.d('galleryInvitation', 'answer recorded');
  await socialRequest<{ ok: boolean }>(`${PATH}/answer`, { method: 'POST' });
}

/**
 * "Activer": turns the `gallery` push on (the account's stored set, the same write as Settings), asks
 * the OS for the notification permission in the app when it is not granted yet (the existing
 * Settings flow, started by this very tap), then records the answer. Resolves false, and records
 * NOTHING, when the preference was not saved: the card stays so the person can try again.
 */
export async function acceptGalleryInvitation(): Promise<boolean> {
  Log.d('galleryInvitation', 'accepted - turning the category on');
  const saved = await notificationPreferences.setPushEnabled('gallery', true);
  if (!saved) {
    Log.d('galleryInvitation', 'the preference was not saved - the card stays');
    return false;
  }
  if (isTauriRuntime() && !(await pushPermissionGranted())) {
    Log.d('galleryInvitation', 'OS permission not granted yet - asking');
    await askPushPermissionFromSettings();
  }
  await answerGalleryInvitation();
  return true;
}

/** "Non merci": records the answer, touches no preference. Throws when it could not be recorded. */
export async function declineGalleryInvitation(): Promise<boolean> {
  Log.d('galleryInvitation', 'declined');
  await answerGalleryInvitation();
  return true;
}
