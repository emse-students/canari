/// <reference types="jest" />

import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { AvatarService } from './avatar.service';
import { AvatarChoiceController } from './avatar-choice.controller';
import type { AvatarChoiceStore } from './avatar-choice.store';

// Nothing here may leave the machine.
jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const ME = 'a'.repeat(64);

/** An in-memory stand-in for the store; the real one is a repository over `avatar_choices`. */
function fakeStore(none: string[] = []) {
  const rows = new Set(none);
  return {
    rows,
    noneAmong: jest.fn(async (ids: readonly string[]) => new Set(ids.filter((i) => rows.has(i)))),
    saveNone: jest.fn(async (id: string) => void rows.add(id)),
    clear: jest.fn(async (id: string) => void rows.delete(id)),
  };
}

function avatarService(store: ReturnType<typeof fakeStore>): AvatarService {
  const config = {
    get: (name: string, fallback?: string) =>
      name === 'MIGALLERY_API_KEY' ? 'k' : (fallback ?? ''),
  } as unknown as ConfigService;
  return new AvatarService(config, store as unknown as AvatarChoiceStore);
}

beforeEach(() => {
  mockedAxios.isAxiosError.mockImplementation(
    (e: unknown) => !!e && typeof e === 'object' && 'isAxiosError' in e
  );
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('"Aucune photo" sticks', () => {
  it('serves initials and never asks the gallery, whatever photo it holds', async () => {
    mockedAxios.get.mockResolvedValue({ status: 200, data: new ArrayBuffer(1), headers: {} });

    const outcome = await avatarService(fakeStore([ME])).fetchUserAvatar(ME);

    expect(outcome.kind).toBe('absent');
    expect(mockedAxios.get.mock.calls).toHaveLength(0);
  });

  it('removes the member from the presence list the gallery gave', async () => {
    mockedAxios.get.mockResolvedValue({ data: { withPhoto: [ME, 'other'] } });

    const present = await avatarService(fakeStore([ME])).fetchAvatarPresence([ME, 'other']);

    expect([...(present ?? [])]).toEqual(['other']);
  });

  it('presence fails closed when the choices cannot be read: unanswered, never "has a photo"', async () => {
    const store = fakeStore([ME]);
    store.noneAmong.mockRejectedValue(new Error('db down'));
    mockedAxios.get.mockResolvedValue({ data: { withPhoto: [ME] } });

    expect(await avatarService(store).fetchAvatarPresence([ME])).toBeNull();
  });

  it('a member who chose nothing is served exactly as before', async () => {
    mockedAxios.get.mockResolvedValue({ status: 200, data: new ArrayBuffer(1), headers: {} });

    await avatarService(fakeStore()).fetchUserAvatar(ME);

    expect(String(mockedAxios.get.mock.calls[0][0])).toBe(
      `https://gallery.mitv.fr/api/users/${ME}/avatar`
    );
  });

  it('a choice that cannot be read is a 502 to retry, never the gallery photo overriding it', async () => {
    const store = fakeStore([ME]);
    store.noneAmong.mockRejectedValue(new Error('db down'));
    mockedAxios.get.mockResolvedValue({ status: 200, data: new ArrayBuffer(1), headers: {} });

    expect((await avatarService(store).fetchUserAvatar(ME)).kind).toBe('unavailable');
    expect(mockedAxios.get.mock.calls).toHaveLength(0);
  });

  it('undoing it serves the gallery again, past the cache the earlier answer left', async () => {
    const store = fakeStore();
    const service = avatarService(store);
    mockedAxios.get.mockResolvedValue({ status: 200, data: new ArrayBuffer(1), headers: {} });
    await service.fetchUserAvatar(ME); // the gallery's photo is cached
    store.rows.add(ME);
    expect((await service.fetchUserAvatar(ME)).kind).toBe('absent');
    store.rows.delete(ME);
    expect((await service.fetchUserAvatar(ME)).kind).toBe('image');
  });
});

describe('coming back from MiGallery', () => {
  it('drops the cached photo so the gallery is asked again', async () => {
    const service = avatarService(fakeStore());
    mockedAxios.get.mockResolvedValue({ status: 200, data: new ArrayBuffer(1), headers: {} });
    await service.fetchUserAvatar(ME);
    await service.fetchUserAvatar(ME);
    expect(mockedAxios.get.mock.calls).toHaveLength(1); // served from the cache

    service.forgetCached(ME);
    await service.fetchUserAvatar(ME);

    expect(mockedAxios.get.mock.calls).toHaveLength(2);
  });
});

describe('only the member acts on their own choice', () => {
  it('every route is `me/...`: none names a member, none lists a photo', () => {
    const proto = AvatarChoiceController.prototype as unknown as Record<string, unknown>;
    const paths = Object.getOwnPropertyNames(proto)
      .filter((n) => n !== 'constructor')
      .filter((n) => Reflect.getMetadata(METHOD_METADATA, proto[n] as object) !== undefined)
      .map((n) => String(Reflect.getMetadata(PATH_METADATA, proto[n] as object)));
    expect(paths.sort()).toEqual([
      'me/avatar-choice',
      'me/avatar-choice',
      'me/avatar-choice',
      'me/avatar-refresh',
    ]);
  });

  it('acts on the authenticated header member only', async () => {
    const store = fakeStore();
    const avatars = { forgetCached: jest.fn() };
    const controller = new AvatarChoiceController(
      store as unknown as AvatarChoiceStore,
      avatars as unknown as AvatarService
    );

    await controller.none(ME);
    expect(store.saveNone).toHaveBeenCalledWith(ME);
    expect(await controller.view(ME)).toEqual({ mode: 'none' });
    await controller.auto(ME);
    expect(await controller.view(ME)).toEqual({ mode: 'auto' });
    controller.refresh(ME);
    expect(avatars.forgetCached).toHaveBeenCalledWith(ME);
  });
});
