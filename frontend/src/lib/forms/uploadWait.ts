/**
 * The sentence a refused send shows while a file is still travelling, DERIVED from state so it clears
 * the moment the last upload settles (no timer, no resend needed). One implementation for the member
 * page and the guest page of a form.
 *
 * `refused` is true once a send was refused for an upload in flight; `uploadingCount` is the live
 * size of the upload set. Returns `waitMessage` only while both hold, `error` otherwise.
 */
export function errorShownWhileUploading(
  refused: boolean,
  uploadingCount: number,
  waitMessage: string,
  error: string
): string {
  return refused && uploadingCount > 0 ? waitMessage : error;
}

/**
 * Records that file question `id` started or stopped uploading, and calls `onIdle` when nothing is
 * in flight any more. `onIdle` is where a page drops its "refused" flag: the refusal belonged to
 * THAT batch of uploads, so a NEW upload started later must not bring the sentence back.
 */
export function setUploadBusy(
  uploading: Set<string>,
  id: string,
  busy: boolean,
  onIdle: () => void
): void {
  if (busy) uploading.add(id);
  else uploading.delete(id);
  if (uploading.size === 0) onIdle();
}
