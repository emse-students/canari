import { afterEach, describe, expect, it, vi } from 'vitest';
import { readLog, type DepositorAccess } from './anonymousApi';
import { judgeTail, tailStart } from './tailWatch';

vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => 'http://social.test' }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => false }));

const access: DepositorAccess = { locator: 'l', token: 't' };
const ALL = ['a', 'b', 'c', 'd', 'e'];

/** A server that serves `log` two entries a page and announces `announced` as its length. */
function serve(log: string[], announced = log.length) {
  const seen: number[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const { from } = JSON.parse(String(init.body)) as { from: number };
      seen.push(from);
      const body = {
        dispositif: 'd',
        id: 'i',
        entries: log.slice(from, from + 2),
        length: announced,
      };
      return new Response(JSON.stringify(body), { status: 200 });
    })
  );
  return seen;
}

afterEach(() => vi.unstubAllGlobals());

describe('readLog across pages', () => {
  it('gives the length the last page announced, and every entry once', async () => {
    const seen = serve(ALL);
    const read = await readLog(access, 1);
    expect(read.entries).toEqual(['b', 'c', 'd', 'e']);
    expect(read.length).toBe(5);
    expect(seen).toEqual([1, 3]);
  });

  it('read from the last held entry over several pages, judges a normal append fine', async () => {
    const held = ['a', 'b', 'c'];
    serve(ALL);
    const read = await readLog(access, tailStart(held));
    expect(read.entries).toEqual(['c', 'd', 'e']);
    expect(judgeTail(held, read)).toBe('fine');
  });

  it('read from the last held entry over several pages, flags a server announcing less', async () => {
    const held = ['a', 'b', 'c'];
    serve(ALL.slice(0, 2), 2);
    const read = await readLog(access, tailStart(held));
    expect(judgeTail(held, read)).toBe('shorter');
  });
});
