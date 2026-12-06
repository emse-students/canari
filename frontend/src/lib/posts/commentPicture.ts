import { MediaService } from '$lib/media';
import { getToken } from '$lib/stores/auth';
import type { PostMediaRef } from '$lib/posts/api';

/** The picture of a comment being written: PREPARED (compressed, its size read) and not uploaded. */
export interface PreparedPicture {
  file: File;
  /** The prepared picture's dimensions, when they could be read (a GIF's are). */
  dims?: { width: number; height: number };
}

/**
 * The DIRECT way of a comment's picture, for an estate that does not serve `queuedWrites` yet: it is
 * encrypted and uploaded here and the comment is sent with its reference, as it always was. The queue
 * (`queueComment`) replaces it the day the estate advertises the capability.
 *
 * @returns the reference the comment route takes (the media fields, no `type`).
 */
export async function uploadCommentPicture(picture: PreparedPicture): Promise<PostMediaRef> {
  // Read at upload time: a token held since the card was drawn expires after 15 min.
  const ref = await new MediaService().encryptAndUpload(
    picture.file,
    await getToken(),
    picture.dims,
    'archive'
  );
  const { type: _type, ...mediaFields } = ref;
  return mediaFields as PostMediaRef;
}
