/**
 * Owner's Firefox console, 2026-11-09: a cold boot sent ten `users/batch` and ten `avatar-presence`,
 * each for another handful of ids, because every tile asks when it mounts - ten turns of the event
 * loop that a one-turn coalescer cannot join. One owner asks for the whole list first.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetchMock = vi.fn<(url: string) => Promise<Response>>();
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (url: string) => apiFetchMock(url) }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));
vi.mock('$lib/paraglide/messages', () => ({
  m: { user_unknown_label: () => 'unknown', user_deleted_label: () => 'deleted' },
}));

const { primeIdentities } = await import('./primeIdentities');
const { resolveUserDisplayName } = await import('./displayName');
const { avatarPhotoPresence } = await import('$lib/utils/avatarPresence');
const { forgetReaderCaches } = await import('$lib/utils/sharedCache');

const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Fresh people per test: the display-name cache is module state that outlives a reader change. */
const peopleFrom = (base: number) => Array.from({ length: 30 }, (_, i) => idOf(base + i));

function install(): void {
  apiFetchMock.mockImplementation(async (url: string) => {
    const ids = decodeURIComponent(url.split('ids=')[1] ?? '').split(',');
    if (url.includes('/avatar-presence')) {
      return new Response(JSON.stringify({ withPhoto: [] }), { status: 200 });
    }
    const users = ids.map((id) => ({ id, firstName: 'A', lastName: id.slice(-2) }));
    return new Response(JSON.stringify({ users, deleted: [], malformed: [] }), { status: 200 });
  });
}

/** Ten surfaces, each mounting in its OWN task, as the tiles do. */
async function mountTenSurfacesInSeparateTasks(people: string[]): Promise<void> {
  for (let surface = 0; surface < 10; surface++) {
    const mine = people.slice(surface * 3, surface * 3 + 3);
    await new Promise<void>((r) => setTimeout(r, 0));
    await Promise.all(mine.flatMap((id) => [resolveUserDisplayName(id), avatarPhotoPresence(id)]));
  }
}

const countOf = (needle: string) =>
  apiFetchMock.mock.calls.filter(([url]) => url.includes(needle)).length;

beforeEach(() => {
  apiFetchMock.mockReset();
  forgetReaderCaches();
  install();
});

describe('primeIdentities', () => {
  it('without it, ten surfaces in ten tasks cost ten requests of each kind (the defect)', async () => {
    await mountTenSurfacesInSeparateTasks(peopleFrom(1));

    expect(countOf('/api/users/batch')).toBe(10);
    expect(countOf('/api/users/avatar-presence')).toBe(10);
  });

  it('with it, the same ten surfaces cost ONE request of each kind', async () => {
    const people = peopleFrom(100);
    primeIdentities(people, 'test');
    await mountTenSurfacesInSeparateTasks(people);

    expect(countOf('/api/users/batch')).toBe(1);
    expect(countOf('/api/users/avatar-presence')).toBe(1);
  });

  it('asks 100 ids per request at most and ignores what is not an account', async () => {
    const many = Array.from({ length: 150 }, (_, i) => idOf(i + 1000));
    const asked = primeIdentities(
      [...many, 'system', '', 'channel_x', many[0].toUpperCase()],
      'test'
    );
    await new Promise<void>((r) => setTimeout(r, 0));

    expect(asked).toBe(150);
    expect(countOf('/api/users/batch')).toBe(2);
    expect(countOf('/api/users/avatar-presence')).toBe(2);
  });

  it('asks nothing for an empty list', () => {
    expect(primeIdentities([], 'test')).toBe(0);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
});
