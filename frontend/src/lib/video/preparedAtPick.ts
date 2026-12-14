import type { PreparedMedia } from '$lib/posts/publishQueue/prepareBeforeQueue';

/**
 * WHAT THE NATIVE PICKER PREPARED, REMEMBERED BY THE FILE IT HANDED BACK.
 *
 * A video over the upload ceiling cannot become a `File` whole (the page died of it, 2026-12-14),
 * so the picker encodes it FROM RANGES before it hands anything back (`nativeAttachPicker.ts`). The
 * `File` it returns is that output. Whoever stages it next - the post composer's publish step, the
 * chat composer - would encode it a SECOND time (slower, and one more generation of loss) unless it
 * can tell: it asks here. A `WeakMap`, so the entry goes with the file and nothing is persisted.
 */
const preparedFiles = new WeakMap<File, PreparedMedia>();

/** Records that `prepared.file` is already the encoder's output, with what was measured making it. */
export function rememberPreparedAtPick(prepared: PreparedMedia): void {
  preparedFiles.set(prepared.file, prepared);
}

/** What was measured preparing `file` at pick time, or `undefined` when it was not prepared there. */
export function preparedAtPick(file: File): PreparedMedia | undefined {
  return preparedFiles.get(file);
}
