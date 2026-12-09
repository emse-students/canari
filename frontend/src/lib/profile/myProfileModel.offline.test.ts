// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sealed = vi.hoisted(() => ({ rows: new Map<string, unknown>() }));
const fetchMyProfile = vi.fn();

vi.mock('$lib/stores/user', () => ({
  getSavedUserId: () => 'me',
  fetchMyProfile: (...a: unknown[]) => fetchMyProfile(...a),
  UserProfileFetchError: class extends Error {
    constructor(readonly status: number) {
      super(`status ${status}`);
    }
  },
}));
vi.mock('$lib/db', () => ({
  getStorage: async (userId: string) => ({
    saveFeedPage: async (key: string, payload: unknown) => {
      sealed.rows.set(`${userId}/${key}`, JSON.parse(JSON.stringify(payload)));
    },
    getFeedPage: async (key: string) => sealed.rows.get(`${userId}/${key}`) ?? null,
    deleteFeedPage: async (key: string) => (sealed.rows.delete(`${userId}/${key}`) ? 1 : 0),
  }),
}));
vi.mock('$lib/profile/api', () => ({
  fetchUserMemberships: async () => [{ associationId: 'a' }],
  fetchUserRoleHistory: async () => [],
  fetchUserParrainage: async () => null,
}));
vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), w: vi.fn() } }));

import { bindLocalCopies } from '$lib/localCopies/localCopyStore.svelte';
import { UserProfileFetchError } from '$lib/stores/user';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { MyProfileModel } from './myProfileModel.svelte';

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

describe('MyProfileModel offline', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    sealed.rows.clear();
    fetchMyProfile.mockReset();
    bindLocalCopies({ userId: 'other', deviceKeyB64: 'K2' });
    bindLocalCopies({ userId: 'me', deviceKeyB64: 'KEY' });
    await settle();
  });

  it('draws the saved own profile, and says so, when the server cannot be reached', async () => {
    fetchMyProfile.mockResolvedValue({ id: 'me', displayName: 'Ada', posts: [{ id: 'p' }] });
    await new MyProfileModel().load();
    await settle();

    fetchMyProfile.mockRejectedValue(new TransportFailureError(new TypeError('Failed to fetch')));
    const offline = new MyProfileModel();
    expect(await offline.load()).toBe('loaded');
    expect(offline.fromCopy).toBe(true);
    expect(offline.profile?.displayName).toBe('Ada');
    expect(offline.memberships).toHaveLength(1);
    expect(offline.profile).not.toHaveProperty('posts');
  });

  it('shows the error, not the copy, when the server ANSWERED 500 or the throw is a bare TypeError', async () => {
    fetchMyProfile.mockResolvedValue({ id: 'me', displayName: 'Ada' });
    await new MyProfileModel().load();
    await settle();
    fetchMyProfile.mockRejectedValue(new UserProfileFetchError(500));
    const answered = new MyProfileModel();
    expect(await answered.load()).toBe('failed');
    expect(answered.fromCopy).toBe(false);
    fetchMyProfile.mockRejectedValue(new TypeError('x is undefined'));
    const bug = new MyProfileModel();
    expect(await bug.load()).toBe('failed');
    expect(bug.fromCopy).toBe(false);
  });

  it('keeps the failure visible when nothing is stored', async () => {
    fetchMyProfile.mockRejectedValue(new TransportFailureError(new TypeError('Failed to fetch')));
    const model = new MyProfileModel();
    expect(await model.load()).toBe('failed');
    expect(model.fromCopy).toBe(false);
  });

  it('never covers a refusal: a 401 still sends the reader to sign in', async () => {
    fetchMyProfile.mockResolvedValue({ id: 'me', displayName: 'Ada' });
    await new MyProfileModel().load();
    await settle();
    fetchMyProfile.mockRejectedValue(new UserProfileFetchError(401));
    const model = new MyProfileModel();
    expect(await model.load()).toBe('unauthenticated');
    expect(model.fromCopy).toBe(false);
  });
});
