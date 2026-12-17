import { createLastAnswerCache } from '$lib/localCopies/lastAnswerCache';
import { readThroughCopy, type CopiedRead } from '$lib/localCopies/readThroughCopy';
import { searchDirectory, type DirectorySearchResult } from '$lib/profile/api';
import { hiddenFromCopies } from '$lib/users/blockedIdsCopy';
import { getSavedUserId } from '$lib/stores/user';

/** The first page of the last few directory searches, sealed on the device. */
const cache = createLastAnswerCache<DirectorySearchResult>({
  slot: 'copy:directory',
  max: 8,
  parse: (v) =>
    !!v &&
    typeof v === 'object' &&
    Array.isArray((v as { users?: unknown }).users) &&
    typeof (v as { total?: unknown }).total === 'number'
      ? (v as DirectorySearchResult)
      : null,
});

type DirectoryParams = Parameters<typeof searchDirectory>[0];

/**
 * A directory search. ONLY THE FIRST PAGE is kept (no `offset`): "load more" is a continuation that
 * means nothing from a copy, so it always asks the server. The key is the whole query, stable by
 * construction (sorted keys), so another filter never draws this one's people.
 */
export function searchDirectoryCopied(
  params: DirectoryParams
): Promise<CopiedRead<DirectorySearchResult>> {
  if (params.offset) {
    return searchDirectory(params).then((value) => ({ value, fromCopy: false }));
  }
  const key = JSON.stringify(
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== '')
      .sort(([a], [b]) => a.localeCompare(b))
  );
  return readThroughCopy(cache, 'DIRECTORY-COPY', key, () => searchDirectory(params)).then(
    async (read) => {
      if (!read.fromCopy) return read;
      // A copy was saved before a block: nobody the reader blocked since (or blocks while offline)
      // is drawn from it.
      const hidden = await hiddenFromCopies(getSavedUserId() ?? '');
      const users = read.value.users.filter((u) => !hidden.has(u.id));
      console.log(
        `[DIRECTORY-COPY] ${read.value.users.length - users.length} blocked account(s) hidden`
      );
      return {
        value: {
          users,
          total: Math.max(0, read.value.total - (read.value.users.length - users.length)),
        },
        fromCopy: true,
      };
    }
  );
}
