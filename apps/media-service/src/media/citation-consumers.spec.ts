import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * THE CALLERS OF A CITATION ROUTE ARE LISTED, AND A NEW ONE FAILS HERE
 * (docs/wiki/services/media-reclaim-and-erasure.md, "Reclaiming public images and vault documents (deletes are reliable)").
 *
 * `internal/owned` and `internal/owned-public` clear a delete reservation on every id they accept
 * ({@link MediaService.ownedBy}, `ownedPublicBy`). That is right for a writer that is about to store
 * the id, and wrong for an asking-only caller: its question would cancel the delete a drain reserved.
 * Nothing in the routes tells the two apart, so the only guard is the list of who calls them. A new
 * caller must either be a writer that stores the id (then add it below, naming why) or use a pure
 * read route that does not exist yet (then build that route with its first consumer, see the
 * backlog entry on media reclaim).
 */

const APPS_DIR = path.resolve(__dirname, '../../..');

/** Route fragments that are citation calls (they clear a delete reservation on an owned id). */
const CITATION_ROUTES = [
  'media/internal/owned-public',
  'media/internal/owned',
  'media/internal/citation-pin',
];

/** Every non-spec source file that names a citation route, and why that caller may cite. */
const CITATION_ROUTE_CALLERS: Record<string, string> = {
  'chat-delivery-service/src/utils/group-avatar-media.ts':
    'group avatar: pins BEFORE the group row write, releases after it (a pin that is lost reverts the write)',
  'social-service/src/internal/public-media-ownership.ts':
    'citing writers: called inside the lockMediaReferences transaction, before the row is written',
  'social-service/src/internal/reel-media.ts':
    'refusedMediaOf: called by writers inside the lockMediaReferences transaction',
};

/** Callers of the wrappers above: each stores the id it asks about. */
const WRAPPER_CALLERS: Record<string, string> = {
  'chat-delivery-service/src/controllers/groups.controller.ts':
    'setGroupImage pins then stores the avatar id',
  'social-service/src/associations/associations.service.ts': 'vault document stores the media id',
  'social-service/src/posts/post-media-retention.service.ts': 'post and comment writers store ids',
  'social-service/src/internal/public-media-ownership.ts': 'citePublicMediaInTx stores the id',
};
const WRAPPERS = ['refusedPublicMediaOf', 'refusedMediaOf', 'pinGroupAvatar'];

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (name.endsWith('.ts') && !/\.(spec|test|d)\.ts$/.test(name)) out.push(full);
  }
  return out;
}

function rel(file: string): string {
  return path.relative(APPS_DIR, file).split(path.sep).join('/');
}

describe('citation route callers', () => {
  const files = sources(APPS_DIR).filter((f) => !rel(f).startsWith('media-service/'));

  it('only the listed files name a citation route', () => {
    const found = files
      .filter((f) => CITATION_ROUTES.some((r) => readFileSync(f, 'utf8').includes(r)))
      .map(rel)
      .sort();
    expect(found).toEqual(Object.keys(CITATION_ROUTE_CALLERS).sort());
  });

  it('only the listed files call a wrapper of a citation route', () => {
    const found = files
      .filter((f) => {
        const text = readFileSync(f, 'utf8');
        return WRAPPERS.some((w) => new RegExp(`\\b${w}\\(`).test(text));
      })
      .map(rel)
      .filter((f) => !f.endsWith('/group-avatar-media.ts') && !f.endsWith('/reel-media.ts'))
      .sort();
    expect(found).toEqual(Object.keys(WRAPPER_CALLERS).sort());
  });
});
