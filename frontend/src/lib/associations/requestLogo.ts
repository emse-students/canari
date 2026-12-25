import { MediaService } from '$lib/media';
import { getToken } from '$lib/stores/auth';
import { Log } from '$lib/utils/Log';

/**
 * Uploads the cropped logo of an association request BEFORE the entity exists (owner, 2026-12-24:
 * any student asks, the BDE decides). The entity-bound route (`POST associations/:id/logo`) needs an
 * existing association, so the logo goes up as a PUBLIC media object, the way a group avatar does
 * (`MediaService.uploadRaw`, which the server resizes to 512px WebP), and the request carries its
 * own-media address. Accepting the request makes the new entity cite it; a request that ends
 * without one lets it go, and the daily public-image reclaim collects it.
 *
 * @param blob The square export of `SquareImageCropper`.
 * @returns The same-origin `/api/media/public/<id>` address the request stores as `logoUrl`.
 * @throws What the upload throws: the caller words it with `uploadFailureText`.
 */
export async function uploadRequestLogo(blob: Blob): Promise<string> {
  Log.d('assoc-request.logo upload', { bytes: blob.size });
  const file = new File([blob], 'logo.jpg', { type: 'image/jpeg' });
  const mediaId = await new MediaService().uploadRaw(file, await getToken());
  Log.d('assoc-request.logo uploaded', { mediaId });
  return `/api/media/public/${mediaId}`;
}
