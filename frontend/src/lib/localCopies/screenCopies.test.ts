// @vitest-environment happy-dom
/**
 * THE SAVED COPIES OF THE FORMS, THE ASSOCIATIONS AND THE DIRECTORY (offline audit rows 30, 35): each
 * screen draws the device's last answer ONLY when the server could not be reached at all, never over
 * a refusal, and a copy never crosses accounts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sealed = vi.hoisted(() => ({ rows: new Map<string, unknown>() }));
const api = vi.hoisted(() => ({
  getForms: vi.fn(),
  getForm: vi.fn(),
  listAssociationDirectory: vi.fn(),
  listMyAssociations: vi.fn(),
  searchDirectory: vi.fn(),
}));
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
vi.mock('$lib/forms/api', () => ({ getForms: api.getForms, getForm: api.getForm }));
vi.mock('$lib/associations/api', () => ({
  listAssociationDirectory: api.listAssociationDirectory,
  listMyAssociations: api.listMyAssociations,
}));
vi.mock('$lib/profile/api', () => ({ searchDirectory: api.searchDirectory }));

import { bindLocalCopies } from '$lib/localCopies/localCopyStore.svelte';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { copiedWindowState, readFormCopied, readFormsList } from '$lib/forms/formsCopy';
import { readAssociationDirectoryCopied } from '$lib/associations/associationsCopy';
import { searchDirectoryCopied } from '$lib/profile/directoryCopy';
import { rememberBlockedIds } from '$lib/users/blockedIdsCopy';
import { oweWrite, resetOwedWritesForTest } from '$lib/utils/chat/owedWrites';

const ME = { userId: 'me', deviceKeyB64: 'KEY' };
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};
const unreachable = async () => {
  throw new TransportFailureError(new TypeError('Failed to fetch'));
};

describe('screen copies', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    sealed.rows.clear();
    Object.values(api).forEach((f) => f.mockReset());
    bindLocalCopies(null);
    bindLocalCopies(ME);
    await settle();
  });

  it('opens the forms list from the copy when unreachable, and says so', async () => {
    api.getForms.mockResolvedValueOnce([{ id: 'f1', title: 'T' }]);
    expect((await readFormsList()).fromCopy).toBe(false);
    api.getForms.mockImplementationOnce(unreachable);
    const read = await readFormsList();
    expect(read).toEqual({ value: [{ id: 'f1', title: 'T' }], fromCopy: true });
  });

  it('opens a form to fill from its own copy only', async () => {
    api.getForm.mockResolvedValueOnce({ id: 'f1', items: [] });
    await readFormCopied('f1');
    api.getForm.mockImplementation(unreachable);
    expect((await readFormCopied('f1')).fromCopy).toBe(true);
    await expect(readFormCopied('other')).rejects.toBeInstanceOf(TransportFailureError);
  });

  it('never covers a refusal the server chose (a 404 or a 500 is an answer)', async () => {
    api.getForm.mockResolvedValueOnce({ id: 'f1', items: [] });
    await readFormCopied('f1');
    api.getForm.mockRejectedValueOnce(new ApiRefusalError(404, null, 'gone'));
    await expect(readFormCopied('f1')).rejects.toBeInstanceOf(ApiRefusalError);
    api.getForm.mockRejectedValueOnce(new ApiRefusalError(500, null, 'boom'));
    await expect(readFormCopied('f1')).rejects.toBeInstanceOf(ApiRefusalError);
  });

  it('opens the associations from the copy when unreachable', async () => {
    api.listAssociationDirectory.mockResolvedValueOnce([{ id: 'a1', name: 'BDE' }]);
    await readAssociationDirectoryCopied();
    api.listAssociationDirectory.mockImplementationOnce(unreachable);
    const read = await readAssociationDirectoryCopied();
    expect(read.fromCopy).toBe(true);
    expect(read.value).toEqual([{ id: 'a1', name: 'BDE' }]);
  });

  it('keeps the first page of a directory search per query, and never a later page', async () => {
    api.searchDirectory.mockResolvedValue({ users: [{ id: 'u1' }], total: 1 });
    await searchDirectoryCopied({ q: 'ada', limit: 50 });
    await searchDirectoryCopied({ q: 'ada', limit: 50, offset: 50 });
    api.searchDirectory.mockImplementation(unreachable);
    expect((await searchDirectoryCopied({ q: 'ada', limit: 50 })).fromCopy).toBe(true);
    await expect(searchDirectoryCopied({ q: 'bob', limit: 50 })).rejects.toBeInstanceOf(
      TransportFailureError
    );
    await expect(searchDirectoryCopied({ q: 'ada', limit: 50, offset: 50 })).rejects.toBeInstanceOf(
      TransportFailureError
    );
  });

  it('never draws a copy for another account', async () => {
    api.getForms.mockResolvedValueOnce([{ id: 'f1' }]);
    await readFormsList();
    await settle();
    bindLocalCopies({ userId: 'other', deviceKeyB64: 'K2' });
    await settle();
    api.getForms.mockImplementationOnce(unreachable);
    await expect(readFormsList()).rejects.toBeInstanceOf(TransportFailureError);
  });

  it('draws a copied form as closed when its end has passed or the close was recorded', () => {
    const past = new Date(Date.now() - 86_400_000).toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(copiedWindowState({ windowState: 'open', closedAt: past } as never)).toBe('closed');
    expect(copiedWindowState({ windowState: 'closed' } as never)).toBe('closed');
    expect(copiedWindowState({ windowState: 'open', opensAt: future } as never)).toBe('not-yet');
    expect(copiedWindowState({ windowState: 'open', closedAt: future } as never)).toBe('open');
  });

  it('never draws from a directory copy someone the reader blocked, known or still owed', async () => {
    resetOwedWritesForTest();
    localStorage.clear();
    api.searchDirectory.mockResolvedValue({
      users: [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }, { id: 'u4' }],
      total: 4,
    });
    await searchDirectoryCopied({ q: 'x', limit: 50 });
    rememberBlockedIds(['u1', 'u4']);
    await settle();
    // u4 was unblocked offline (owed), u3 blocked offline (owed).
    oweWrite('me', { kind: 'user-block', target: 'u4', payload: { userId: 'u4', blocked: false } });
    oweWrite('me', { kind: 'user-block', target: 'u3', payload: { userId: 'u3', blocked: true } });
    api.searchDirectory.mockImplementation(unreachable);
    const read = await searchDirectoryCopied({ q: 'x', limit: 50 });
    expect(read.fromCopy).toBe(true);
    expect(read.value.users.map((u) => u.id)).toEqual(['u2', 'u4']);
    expect(read.value.total).toBe(2);
  });
});
