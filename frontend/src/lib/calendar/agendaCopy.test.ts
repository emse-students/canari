// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sealed = vi.hoisted(() => ({ rows: new Map<string, unknown>() }));
vi.mock('$lib/stores/user', () => ({ getSavedUserId: () => 'me' }));
vi.mock('$lib/db', () => ({
  getStorage: async (userId: string) => ({
    saveFeedPage: async (key: string, payload: unknown) => {
      sealed.rows.set(`${userId}/${key}`, JSON.parse(JSON.stringify(payload)));
    },
    getFeedPage: async (key: string) => sealed.rows.get(`${userId}/${key}`) ?? null,
    deleteFeedPage: async (key: string) => (sealed.rows.delete(`${userId}/${key}`) ? 1 : 0),
  }),
}));

import { bindLocalCopies } from '$lib/localCopies/localCopyStore.svelte';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { readAgendaWindow } from './agendaCopy';

const ME = { userId: 'me', deviceKeyB64: 'KEY' };
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};
const ev = (id: string) => ({ id, title: id }) as unknown as AssociationCalendarFeedEvent;

describe('readAgendaWindow', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    sealed.rows.clear();
    bindLocalCopies(null);
    bindLocalCopies(ME);
    await settle();
  });

  it('draws the saved window when the server cannot be reached, and says so', async () => {
    await readAgendaWindow('feed|grid|2026-12', async () => [ev('e1')]);
    const offline = await readAgendaWindow('feed|grid|2026-12', async () => {
      throw new TransportFailureError(new TypeError('Failed to fetch'));
    });
    expect(offline).toEqual({ events: [ev('e1')], fromCopy: true });
  });

  it('never covers a refusal the server chose', async () => {
    await readAgendaWindow('k', async () => [ev('e1')]);
    await expect(
      readAgendaWindow('k', async () => {
        throw new ApiRefusalError(403, null, 'forbidden');
      })
    ).rejects.toBeInstanceOf(ApiRefusalError);
  });

  it('shows the error, not the copy, when the server ANSWERED 500', async () => {
    await readAgendaWindow('k', async () => [ev('e1')]);
    await expect(
      readAgendaWindow('k', async () => {
        throw new ApiRefusalError(500, null, 'boom');
      })
    ).rejects.toBeInstanceOf(ApiRefusalError);
  });

  it('does not take a bare TypeError for a transport failure', async () => {
    await readAgendaWindow('k', async () => [ev('e1')]);
    await expect(
      readAgendaWindow('k', async () => {
        throw new TypeError('x is undefined');
      })
    ).rejects.toThrow('x is undefined');
  });

  it('keeps the failure when nothing is stored for that window', async () => {
    await readAgendaWindow('k', async () => [ev('e1')]);
    await expect(
      readAgendaWindow('another', async () => {
        throw new TransportFailureError(new TypeError('Failed to fetch'));
      })
    ).rejects.toThrow('Failed to fetch');
  });

  it('serves a window per key, never another surface or month', async () => {
    await readAgendaWindow('a|grid|2026-12', async () => [ev('dec')]);
    await expect(
      readAgendaWindow('a|grid|2027-1', async () => {
        throw new TransportFailureError(new TypeError('x'));
      })
    ).rejects.toThrow();
  });
});
