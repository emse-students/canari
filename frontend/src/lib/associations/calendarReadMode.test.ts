import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * EVERY AGENDA READ NAMES ITS MODE (1.12.5): the server's default (`next`, one row per series) is
 * going away at the next floor, so a caller that leaned on it would silently change what it draws.
 * These pin the request each caller sends.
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

function answer(body: unknown) {
  request.mockResolvedValue({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  } as unknown as Response);
}

const lastUrl = () => new URL(String(request.mock.calls.at(-1)?.[0]), 'http://x');

describe('agenda reads name their mode', () => {
  beforeEach(() => request.mockReset());

  it('listAggregatedCalendarFeed sends occurrences=1 when asked for sessions', async () => {
    answer([]);
    const { listAggregatedCalendarFeed } = await import('./api');
    await listAggregatedCalendarFeed({ from: 'a', to: 'b', occurrences: true });
    expect(lastUrl().searchParams.get('occurrences')).toBe('1');
  });

  it('the picker keeps the NEXT session of a series started months ago, not its first', async () => {
    const day = 86_400_000;
    const at = (d: number) => new Date(Date.now() + d * day).toISOString();
    const row = (key: string, d: number) => ({
      id: 'series',
      occurrenceKey: key,
      startsAt: at(d),
      presentation: 'association',
    });
    answer([row('t1', -300), row('t2', -10), row('t3', 5), row('t4', 12)]);
    const { listLinkableValidatedCalendarEvents } = await import('./api');
    const out = await listLinkableValidatedCalendarEvents('asso-1');
    expect(out.map((e) => e.occurrenceKey)).toEqual(['t3']);
    answer([row('t1', -300), row('t2', -10)]);
    expect(
      (await listLinkableValidatedCalendarEvents('asso-1')).map((e) => e.occurrenceKey)
    ).toEqual(['t2']);
  });

  it('listLinkableValidatedCalendarEvents reads sessions, then keeps one row per series, never a neutral event', async () => {
    const row = (id: string, key: string | undefined, presentation = 'association') => ({
      id,
      occurrenceKey: key,
      presentation,
    });
    answer([
      row('series', 't1'),
      row('series', 't2'),
      row('single', undefined),
      row('neutral', undefined, 'neutral'),
    ]);
    const { listLinkableValidatedCalendarEvents } = await import('./api');
    const out = await listLinkableValidatedCalendarEvents('asso-1');
    expect(lastUrl().searchParams.get('occurrences')).toBe('1');
    expect(out.map((e) => e.id)).toEqual(['series', 'single']);
  });
});
