/// <reference types="jest" />

import { BadRequestException } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { AvatarService } from './avatar.service';
import { AvatarChoiceController } from './avatar-choice.controller';
import { AvatarChoiceService, parseAvatarChoice } from './avatar-choice.service';
import type { AvatarChoiceRead, AvatarChoiceStore } from './avatar-choice.store';

// Nothing here may leave the machine.
jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const ME = 'a'.repeat(64);
const ASSET = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';
const CROP = { x: 100, y: 120, s: 600 };

/** An in-memory stand-in for the store; the real one is a repository over `avatar_choices`. */
function fakeStore(initial: Record<string, AvatarChoiceRead> = {}) {
  const rows = new Map(Object.entries(initial));
  const store = {
    rows,
    choiceOf: jest.fn(async (id: string) => rows.get(id) ?? null),
    choicesOf: jest.fn(async (ids: readonly string[]) => {
      const out = new Map<string, AvatarChoiceRead>();
      for (const id of ids) if (rows.has(id)) out.set(id, rows.get(id)!);
      return out;
    }),
    savePhoto: jest.fn(async (id: string, assetId: string, crop) => {
      rows.set(id, { mode: 'photo', assetId, crop, lapsed: false });
    }),
    saveNone: jest.fn(async (id: string) => {
      rows.set(id, { mode: 'none' });
    }),
    clear: jest.fn(async (id: string) => {
      rows.delete(id);
    }),
    markLapsed: jest.fn(async () => undefined),
    clearLapse: jest.fn(async () => undefined),
  };
  return store;
}

function avatarService(store: ReturnType<typeof fakeStore>, key = 'k'): AvatarService {
  const config = {
    get: (name: string, fallback?: string) =>
      name === 'MIGALLERY_API_KEY' ? key : (fallback ?? ''),
  } as unknown as ConfigService;
  return new AvatarService(config, store as unknown as AvatarChoiceStore);
}

const httpError = (status: number) => ({ isAxiosError: true, response: { status }, message: 'x' });

beforeEach(() => {
  mockedAxios.isAxiosError.mockImplementation(
    (e: unknown) => !!e && typeof e === 'object' && 'isAxiosError' in e
  );
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('the avatar the proxy serves follows the member choice', () => {
  it('"none" sticks: initials, and the gallery is never asked, whatever photo it holds', async () => {
    const store = fakeStore({ [ME]: { mode: 'none' } });
    mockedAxios.get.mockResolvedValue({ status: 200, data: new ArrayBuffer(1), headers: {} });

    const outcome = await avatarService(store).fetchUserAvatar(ME);

    expect(outcome.kind).toBe('absent');
    // The automatic pick would have answered an image: it must not even be asked.
    expect(mockedAxios.get.mock.calls).toHaveLength(0);
  });

  it('"none" also removes the member from the presence list the gallery gave', async () => {
    const store = fakeStore({ [ME]: { mode: 'none' } });
    mockedAxios.get.mockResolvedValue({ data: { withPhoto: [ME, 'other'] } });

    const present = await avatarService(store).fetchAvatarPresence([ME, 'other']);

    expect([...(present ?? [])]).toEqual(['other']);
  });

  it('a chosen photo is fetched as the member square, never as the automatic photo', async () => {
    const store = fakeStore({ [ME]: { mode: 'photo', assetId: ASSET, crop: CROP, lapsed: false } });
    mockedAxios.get.mockResolvedValue({
      status: 200,
      data: new ArrayBuffer(3),
      headers: { 'content-type': 'image/webp', etag: '"v"' },
    });

    const outcome = await avatarService(store).fetchUserAvatar(ME);

    expect(outcome.kind).toBe('image');
    const url = String(mockedAxios.get.mock.calls[0][0]);
    expect(url).toContain(`/api/users/${ME}/avatar-crop?`);
    expect(url).toContain(`asset=${ASSET}`);
    expect(url).toContain('x=100');
    expect(url).toContain('y=120');
    expect(url).toContain('s=600');
  });

  it('a member who chose nothing keeps the automatic photo (their photo does not change overnight)', async () => {
    const store = fakeStore();
    mockedAxios.get.mockResolvedValue({ status: 200, data: new ArrayBuffer(1), headers: {} });

    await avatarService(store).fetchUserAvatar(ME);

    expect(String(mockedAxios.get.mock.calls[0][0])).toBe(
      `https://gallery.mitv.fr/api/users/${ME}/avatar`
    );
  });

  it('a changed square is never answered from the old one (the cache key carries the square)', async () => {
    const store = fakeStore({ [ME]: { mode: 'photo', assetId: ASSET, crop: CROP, lapsed: false } });
    mockedAxios.get.mockResolvedValue({ status: 200, data: new ArrayBuffer(1), headers: {} });
    const service = avatarService(store);
    await service.fetchUserAvatar(ME);
    store.rows.set(ME, { mode: 'photo', assetId: ASSET, crop: { ...CROP, x: 300 }, lapsed: false });

    await service.fetchUserAvatar(ME);

    expect(mockedAxios.get.mock.calls).toHaveLength(2);
    expect(String(mockedAxios.get.mock.calls[1][0])).toContain('x=300');
  });

  it('a photo deleted or hidden falls back to initials, records the lapse ONCE, and picks nothing else', async () => {
    const store = fakeStore({ [ME]: { mode: 'photo', assetId: ASSET, crop: CROP, lapsed: false } });
    mockedAxios.get.mockRejectedValue(httpError(404));
    const service = avatarService(store);

    expect((await service.fetchUserAvatar(ME)).kind).toBe('absent');
    expect(store.markLapsed).toHaveBeenCalledTimes(1);

    // The row now says it lapsed: further asks (past the absence cache) log and record nothing more.
    store.rows.set(ME, { mode: 'photo', assetId: ASSET, crop: CROP, lapsed: true });
    const fresh = avatarService(store);
    expect((await fresh.fetchUserAvatar(ME)).kind).toBe('absent');
    expect(store.markLapsed).toHaveBeenCalledTimes(1);

    // NEVER AUTO-PICK ANOTHER: every upstream call was the chosen square, none the automatic URL.
    for (const call of mockedAxios.get.mock.calls) {
      expect(String(call[0])).toContain('/avatar-crop?');
    }
  });

  it('a lapsed member is not offered to clients as having a photo', async () => {
    const store = fakeStore({ [ME]: { mode: 'photo', assetId: ASSET, crop: CROP, lapsed: true } });
    mockedAxios.get.mockResolvedValue({ data: { withPhoto: [] } });

    const present = await avatarService(store).fetchAvatarPresence([ME]);

    expect(present?.has(ME)).toBe(false);
  });

  it('a gallery outage is NOT recorded as a lapse', async () => {
    const store = fakeStore({ [ME]: { mode: 'photo', assetId: ASSET, crop: CROP, lapsed: false } });
    mockedAxios.get.mockRejectedValue(httpError(503));

    expect((await avatarService(store).fetchUserAvatar(ME)).kind).toBe('unavailable');
    expect(store.markLapsed).not.toHaveBeenCalled();
  });
});

describe('what the picker offers and stores', () => {
  it('lists only what the gallery offers, and only the two fields of each photo', async () => {
    const store = fakeStore();
    mockedAxios.get.mockResolvedValue({
      data: {
        photos: [
          { asset_id: ASSET, face: { x: 0.1, y: 0.2, w: 0.3, h: 0.3 }, other_member: 'leak' },
          { asset_id: '../x', face: { x: 0, y: 0, w: 1, h: 1 } },
          { asset_id: 'ok', face: { x: 'bad' } },
        ],
      },
    });

    const answer = await avatarService(store).listCandidates(ME);

    expect(answer).toEqual({
      kind: 'list',
      photos: [{ asset_id: ASSET, face: { x: 0.1, y: 0.2, w: 0.3, h: 0.3 } }],
    });
  });

  it('a gallery that cannot answer is an outage, never "you have no photo"', async () => {
    mockedAxios.get.mockRejectedValue(httpError(503));
    const service = new AvatarChoiceService(avatarService(fakeStore()), fakeStore() as never);

    await expect(service.candidates(ME)).rejects.toMatchObject({ status: 503 });
  });

  it('stores a photo only once the gallery served that square for this member', async () => {
    const store = fakeStore();
    mockedAxios.get.mockResolvedValue({ status: 200, data: new ArrayBuffer(1), headers: {} });
    const service = new AvatarChoiceService(avatarService(store), store as never);

    await service.choose(ME, { mode: 'photo', assetId: ASSET, crop: CROP });

    expect(store.savePhoto).toHaveBeenCalledWith(ME, ASSET, CROP);
    // The probe carried the MEMBER's own id and nothing else.
    expect(String(mockedAxios.get.mock.calls[0][0])).toContain(`/api/users/${ME}/avatar-crop?`);
  });

  it('stores NOTHING for a photo the member may not see (the gallery answers 404)', async () => {
    const store = fakeStore();
    mockedAxios.get.mockRejectedValue(httpError(404));
    const service = new AvatarChoiceService(avatarService(store), store as never);

    await expect(
      service.choose(ME, { mode: 'photo', assetId: ASSET, crop: CROP })
    ).rejects.toMatchObject({ status: 404 });
    expect(store.savePhoto).not.toHaveBeenCalled();
  });

  it('stores NOTHING for a square that misses the face (422), and nothing when nobody could say', async () => {
    const store = fakeStore();
    const service = new AvatarChoiceService(avatarService(store), store as never);

    mockedAxios.get.mockRejectedValue(httpError(422));
    await expect(
      service.choose(ME, { mode: 'photo', assetId: ASSET, crop: CROP })
    ).rejects.toMatchObject({ status: 422 });

    mockedAxios.get.mockRejectedValue(httpError(503));
    await expect(
      service.choose(ME, { mode: 'photo', assetId: ASSET, crop: CROP })
    ).rejects.toMatchObject({ status: 503 });
    expect(store.savePhoto).not.toHaveBeenCalled();
  });

  it('"none" needs no gallery, and "automatic" is the row going away', async () => {
    const store = fakeStore();
    const service = new AvatarChoiceService(avatarService(store, ''), store as never);

    expect(await service.choose(ME, { mode: 'none' })).toEqual({ mode: 'none' });
    expect(await service.view(ME)).toEqual({ mode: 'none' });
    expect(await service.reset(ME)).toEqual({ mode: 'auto' });
    expect(await service.view(ME)).toEqual({ mode: 'auto' });
    expect(mockedAxios.get.mock.calls).toHaveLength(0);
  });
});

describe('the request body', () => {
  it('accepts exactly the two shapes', () => {
    expect(parseAvatarChoice({ mode: 'none' })).toEqual({ mode: 'none' });
    expect(parseAvatarChoice({ mode: 'photo', assetId: ASSET, crop: CROP, extra: 1 })).toEqual({
      mode: 'photo',
      assetId: ASSET,
      crop: CROP,
    });
  });

  it.each([
    undefined,
    {},
    { mode: 'auto' },
    { mode: 'photo' },
    { mode: 'photo', assetId: '../x', crop: CROP },
    { mode: 'photo', assetId: ASSET, crop: { x: 0.5, y: 0, s: 500 } },
    { mode: 'photo', assetId: ASSET, crop: { x: 0, y: 0, s: 0 } },
    { mode: 'photo', assetId: ASSET, crop: { x: 0, y: 1001, s: 500 } },
    { mode: 'photo', assetId: ASSET, crop: { x: 0, y: 0, s: 1001 } },
  ])('refuses %j', (body) => {
    expect(() => parseAvatarChoice(body)).toThrow(BadRequestException);
  });
});

describe('nobody reads or writes another member candidates', () => {
  it('every route is `me/...`: none names a member', () => {
    const proto = AvatarChoiceController.prototype as unknown as Record<string, unknown>;
    const paths = Object.getOwnPropertyNames(proto)
      .filter((n) => n !== 'constructor')
      .filter((n) => Reflect.getMetadata(METHOD_METADATA, proto[n] as object) !== undefined)
      .map((n) => String(Reflect.getMetadata(PATH_METADATA, proto[n] as object)));
    expect(paths.length).toBeGreaterThanOrEqual(5);
    for (const path of paths) expect(path.startsWith('me/')).toBe(true);
  });

  it('the member the gallery is asked about is the authenticated header, whatever else is sent', async () => {
    const choices = {
      candidates: jest.fn().mockResolvedValue({ photos: [] }),
      choose: jest.fn().mockResolvedValue({ mode: 'none' }),
    };
    const controller = new AvatarChoiceController(choices as unknown as AvatarChoiceService);

    await controller.candidates(ME);
    // A body naming another member is not a field of the request at all.
    await controller.choose(ME, { mode: 'none', userId: 'someone-else' });

    expect(choices.candidates).toHaveBeenCalledWith(ME);
    expect(choices.choose).toHaveBeenCalledWith(ME, { mode: 'none' });
  });
});
