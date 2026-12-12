import { LOGO_CACHE_MAX_ENTRIES, trimLogoCache } from './associationLogoCache';

/** A Cache stand-in that keeps insertion order, like the real one. */
function fakeCache(urls: string[]) {
  const store = [...urls];
  return {
    store,
    keys: async () => store.map((url) => ({ url }) as Request),
    delete: async (req: Request) => {
      const i = store.indexOf(req.url);
      if (i >= 0) store.splice(i, 1);
      return i >= 0;
    },
  };
}

describe('trimLogoCache', () => {
  it('keeps a bucket at or under the cap untouched', async () => {
    const c = fakeCache(['a', 'b']);
    expect(await trimLogoCache(c as unknown as Cache, 2)).toBe(0);
    expect(c.store).toEqual(['a', 'b']);
  });

  it('evicts the oldest-written entries beyond the cap', async () => {
    const c = fakeCache(['a', 'b', 'c', 'd']);
    expect(await trimLogoCache(c as unknown as Cache, 2)).toBe(2);
    expect(c.store).toEqual(['c', 'd']);
  });

  it('has a finite default cap', () => {
    expect(Number.isFinite(LOGO_CACHE_MAX_ENTRIES)).toBe(true);
  });

  it('never throws when the cache cannot be listed', async () => {
    const broken = {
      keys: async () => {
        throw new Error('boom');
      },
    };
    expect(await trimLogoCache(broken as unknown as Cache, 1)).toBe(0);
  });
});
