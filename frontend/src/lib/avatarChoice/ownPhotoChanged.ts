import { forgetUserAvatar } from '$lib/utils/userAvatarCache';
import { reloadOwnAvatarInBrowser } from './api';

/**
 * THE ONE FUNNEL EVERY CHANGE OF THE OWN PHOTO ENDS IN: "Aucune photo", "Reprendre la photo de
 * MiGallery" and the return from MiGallery's picker. The browser may hold a cached 404
 * (`max-age=600`) from the time the member showed none, or a cached photo, so its entry for the own
 * avatar URL is replaced FIRST; only then is this device's copy forgotten, so the redraw that follows
 * reads the fresh answer. No timer: the caller runs it on the change or the return.
 */
export async function afterOwnPhotoChange(userId: string): Promise<void> {
  await reloadOwnAvatarInBrowser(userId);
  forgetUserAvatar(userId);
}
