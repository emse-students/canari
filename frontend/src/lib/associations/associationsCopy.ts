import { createLastAnswerCache } from '$lib/localCopies/lastAnswerCache';
import { readThroughCopy, type CopiedRead } from '$lib/localCopies/readThroughCopy';
import {
  listAssociationDirectory,
  listMyAssociations,
  type Association,
} from '$lib/associations/api';

/** The associations screen: the directory of associations and the reader's own, one slot. */
const cache = createLastAnswerCache<Association[]>({
  slot: 'copy:associations',
  max: 4,
  parse: (v) =>
    Array.isArray(v) &&
    v.every((a) => !!a && typeof a === 'object' && typeof (a as { id?: unknown }).id === 'string')
      ? (v as Association[])
      : null,
});

/** Every association of the directory, or the device's last list when the server is unreachable. */
export function readAssociationDirectoryCopied(): Promise<CopiedRead<Association[]>> {
  return readThroughCopy(cache, 'ASSOCIATIONS-COPY', 'directory', () =>
    listAssociationDirectory('association')
  );
}

/** The reader's own associations, or the device's last list when the server is unreachable. */
export function readMyAssociationsCopied(): Promise<CopiedRead<Association[]>> {
  return readThroughCopy(cache, 'ASSOCIATIONS-COPY', 'mine', listMyAssociations);
}
