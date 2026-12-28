/**
 * `createSpace` writes the space in ONE small call and the column's hours in a second, so the
 * creation body never nears the edge WAF's 1000-leaf budget (docs/wiki/legacy-compatibility.md,
 * "The first hours inside the space creation"). A failed second call leaves a usable space and says so.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => 'https://social.test' }));

import { createSpace } from './api';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const lines = [{ weekday: 1, onDate: null, startTime: '08:00', endTime: '20:00' }];

beforeEach(() => apiFetch.mockReset());

describe('createSpace', () => {
  it('creates the space bare, then puts its hours on the returned column', async () => {
    apiFetch
      .mockResolvedValueOnce(ok({ id: 's1', resourceId: 'col1' }))
      .mockResolvedValueOnce(ok({}));
    const out = await createSpace(
      'Salle',
      'assoc',
      { lines, exceptions: [] },
      { slotMode: 'step' }
    );
    expect(out).toEqual({ id: 's1', resourceId: 'col1', hoursSaved: true });
    const [post, put] = apiFetch.mock.calls;
    expect(post[0]).toBe('https://social.test/api/bookings/spaces');
    const sent = JSON.parse(post[1].body);
    expect(sent).toEqual({ slotMode: 'step', name: 'Salle', associationId: 'assoc' });
    expect(put[0]).toBe('https://social.test/api/bookings/resources/col1/availability');
    expect(put[1].method).toBe('PUT');
    expect(JSON.parse(put[1].body)).toEqual({ lines, exceptions: [] });
  });

  it('makes no second call when there are no hours', async () => {
    apiFetch.mockResolvedValueOnce(ok({ id: 's1', resourceId: 'col1' }));
    expect(await createSpace('Salle', null, { lines: [], exceptions: [] })).toMatchObject({
      hoursSaved: true,
    });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the created space and reports the hours not saved when the second call fails', async () => {
    apiFetch
      .mockResolvedValueOnce(ok({ id: 's1', resourceId: 'col1' }))
      .mockResolvedValueOnce(new Response('{}', { status: 500 }));
    expect(await createSpace('Salle', null, { lines, exceptions: [] })).toEqual({
      id: 's1',
      resourceId: 'col1',
      hoursSaved: false,
    });
  });

  it('still throws when the creation itself is refused', async () => {
    apiFetch.mockResolvedValueOnce(new Response('{"code":"too-many-spaces"}', { status: 409 }));
    await expect(createSpace('Salle', null, { lines, exceptions: [] })).rejects.toMatchObject({
      code: 'too-many-spaces',
    });
  });
});
