import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * THE DIRECTORY AND THE CATALOGUE ARE TWO QUESTIONS, AND NEITHER MAY ANSWER FOR THE OTHER (D37).
 *
 * The server lists a reader's DIRECTORY by default (the associations reaching their spaces, plus
 * their own). Every picker and admin screen needs the whole catalogue and asks for it by name; only
 * `/associations` and `/lists` read the directory. Both go through one cache, so the key has to
 * separate them - a directory held under the catalogue's key would empty a co-organiser picker.
 */

const request = vi.fn();

vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: (...args: unknown[]) => request(...args),
}));
vi.mock('$lib/stores/auth', () => ({ getToken: () => 'tok' }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: (p: string) => p, socialUrl: (p: string) => p }));
vi.mock('$lib/utils/fileDownload', () => ({ downloadDecryptedFile: vi.fn() }));
vi.mock('$lib/stores/userState.svelte', () => ({
  setAssociationSuperAdmin: vi.fn(),
  setContentModerator: vi.fn(),
  setEventValidator: vi.fn(),
}));

/** `request` reads the body as TEXT and parses it itself, so a `json()` stub is never called. */
function ok(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) } as unknown as Response;
}

/** Re-imports the module so its cache starts empty for each case. */
async function freshApi() {
  vi.resetModules();
  return import('./api');
}

/** The paths requested, in order, without the base the module prefixes (unset under test). */
const paths = () =>
  request.mock.calls.map((c) => String(c[0]).slice(String(c[0]).indexOf('/api/')));

// The module graph's first transform is paid here, once, not inside the first case - under a
// whole-folder run it exceeded the 5 s case timeout (see membershipProbe.test.ts).
beforeAll(async () => {
  await import('./api');
}, 60_000);

beforeEach(() => {
  request.mockReset();
  request.mockImplementation(async () => ok([]));
});

describe('association listing scopes', () => {
  it('asks the catalogue by name for a picker', async () => {
    const { listAssociations } = await freshApi();
    await listAssociations('association');
    expect(paths()).toEqual(['/api/associations?scope=all&type=association']);
  });

  it('asks the directory, with the map filter, for the directory pages', async () => {
    const { listAssociationDirectory } = await freshApi();
    await listAssociationDirectory('list');
    await listAssociationDirectory(undefined, { campus: 'gardanne', formation: 'ISMIN' });
    expect(paths()).toEqual([
      '/api/associations?scope=directory&type=list',
      '/api/associations?scope=directory&campus=gardanne&formation=ISMIN',
    ]);
  });

  it('never serves one scope from the other one held in the cache', async () => {
    const { listAssociations, listAssociationDirectory } = await freshApi();
    await listAssociations();
    await listAssociationDirectory();
    await listAssociations();
    expect(paths()).toEqual(['/api/associations?scope=all', '/api/associations?scope=directory']);
  });
});

/**
 * EVERY WRITE THAT CHANGES WHAT THE DIRECTORY ANSWERS DROPS IT (the comment on
 * `associationDirectory`): an association's audience rules ARE the directory, and designating a BDE
 * can add the rule that makes it reach its space. Without the drop, the directory stayed stale for
 * five minutes after the admin grid saved.
 */
describe('writes that change the directory drop it', () => {
  it('asks the directory again after an association audience is saved', async () => {
    const { listAssociationDirectory, setAssociationAudiences } = await freshApi();
    await listAssociationDirectory();
    await setAssociationAudiences('a1', [{ formation: null, campus: 'gardanne' }]);
    await listAssociationDirectory();
    expect(paths()).toEqual([
      '/api/associations?scope=directory',
      '/api/associations/a1/audiences',
      '/api/associations?scope=directory',
    ]);
  });

  it('asks the directory again after a space BDE is designated', async () => {
    const { listAssociationDirectory, setSpaceBde } = await freshApi();
    await listAssociationDirectory();
    await setSpaceBde('s1', 'a1');
    await listAssociationDirectory();
    expect(paths()).toEqual([
      '/api/associations?scope=directory',
      '/api/associations/spaces/s1/bde',
      '/api/associations?scope=directory',
    ]);
  });

  it('CONTROL: a read alone does not drop it', async () => {
    const { listAssociationDirectory } = await freshApi();
    await listAssociationDirectory();
    await listAssociationDirectory();
    expect(paths()).toEqual(['/api/associations?scope=directory']);
  });
});

describe('getAssociationFromCatalogue - a feed of cards reads ONE catalogue', () => {
  it('serves N associations by id from one request, and null for an absent one', async () => {
    request.mockImplementation(async () =>
      ok([
        { id: 'a1', name: 'A' },
        { id: 'a2', name: 'B' },
        { id: 'a3', name: 'C' },
      ])
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { getAssociationFromCatalogue } = await freshApi();
    const got = await Promise.all(['a1', 'a2', 'a3'].map((id) => getAssociationFromCatalogue(id)));
    expect(got.map((a) => a?.name)).toEqual(['A', 'B', 'C']);
    expect(await getAssociationFromCatalogue('gone')).toBeNull();
    expect(paths()).toHaveLength(2); // the first read, and the ONE re-read the miss of "gone" asked
  });
});

describe('getAssociationFromCatalogue - a miss re-reads the catalogue once', () => {
  it('finds an association created after the cache filled, with one shared re-read', async () => {
    let created = false;
    request.mockImplementation(async () =>
      ok(
        created
          ? [
              { id: 'a1', name: 'A' },
              { id: 'new', name: 'N' },
            ]
          : [{ id: 'a1', name: 'A' }]
      )
    );
    const { getAssociationFromCatalogue } = await freshApi();
    await getAssociationFromCatalogue('a1');
    created = true;
    const got = await Promise.all([
      getAssociationFromCatalogue('new'),
      getAssociationFromCatalogue('new'),
      getAssociationFromCatalogue('new'),
    ]);
    expect(got.map((a) => a?.name)).toEqual(['N', 'N', 'N']);
    expect(paths()).toEqual(['/api/associations?scope=all', '/api/associations?scope=all']);
  });

  it('keeps a miss after the re-read unknown, re-reads no more, and logs once per id', async () => {
    request.mockImplementation(async () => ok([{ id: 'a1', name: 'A' }]));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { getAssociationFromCatalogue } = await freshApi();
    for (let i = 0; i < 3; i++) expect(await getAssociationFromCatalogue('gone')).toBeNull();
    expect(paths()).toHaveLength(2);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('gone'.slice(0, 8)))).toHaveLength(
      1
    );
  });
});
