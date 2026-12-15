import type { PreparedMedia } from '$lib/posts/publishQueue/prepareBeforeQueue';

/**
 * WHAT THE NATIVE PICKER PREPARED, REMEMBERED BY THE FILE IT HANDED BACK.
 *
 * A video over the upload ceiling cannot become a `File` whole (the page died of it, 2026-12-14),
 * so the picker encodes it FROM RANGES before it hands anything back (`nativeAttachPicker.ts`). The
 * `File` it returns is that output. Whoever stages it next - the post composer's publish step, the
 * chat composer - would encode it a SECOND time (slower, and one more generation of loss) unless it
 * can tell: it asks here. A `WeakMap`, so the entry goes with the file and nothing is persisted.
 *
 * THE BYTE BUDGET IT WAS ENCODED FOR IS KEPT TOO: the picker encodes for the upload ceiling, and a
 * conversation may allow less. An entry that fits the asker's budget is a hit; one encoded for a
 * larger budget is NOT (the asker encodes the output again, to its own budget).
 */
const preparedFiles = new WeakMap<
  File,
  { prepared: PreparedMedia; budgetBytes: number | undefined }
>();

/**
 * Records that `prepared.file` is already the encoder's output, with what was measured making it.
 *
 * @param budgetBytes The `maxBytes` the encode was given; `undefined` when it had no byte budget.
 */
export function rememberPreparedAtPick(
  prepared: PreparedMedia,
  budgetBytes: number | undefined
): void {
  preparedFiles.set(prepared.file, { prepared, budgetBytes });
}

/**
 * What was measured preparing `file` at pick time, or `undefined` when it was not prepared there OR
 * was prepared for a larger budget than `maxBytes` (the byte budget the asker must respect;
 * `undefined` is "none"). A file that is merely a copy of the encoder's output is no hit: the
 * entry is keyed by the very object the picker returned.
 */
export function preparedAtPick(
  file: File,
  maxBytes: number | undefined
): PreparedMedia | undefined {
  const entry = preparedFiles.get(file);
  if (!entry) return undefined;
  const fits =
    entry.budgetBytes === undefined
      ? maxBytes === undefined
      : maxBytes === undefined || entry.budgetBytes <= maxBytes;
  if (!fits) {
    console.info(
      `[PreparedAtPick] a pick encoded for ${entry.budgetBytes ?? 'no'} bytes does not fit ${maxBytes ?? 'no'}: encoded again`
    );
    return undefined;
  }
  return entry.prepared;
}
