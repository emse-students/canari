/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { AvatarService, avatarVersionOfEtag, type AvatarOutcome } from './avatar.service';
import { UsersController } from './users.controller';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

/** The vector MiGallery pins too (`tests/avatar-presence.test.ts`): same asset id, same version. */
/** MiGallery's crop key: asset, face index and stored box. */
const ASSET_A = 'asset-a:0:1,2,3,4,100,200';
const VERSION_A = '8f53a3be587250eb';
const VERSION_B = avatarVersionOfEtag('"asset-b:0:1,2,3,4,100,200"');

/**
 * THE VERSION IN THE AVATAR URL, AND WHAT IT MAY CLAIM.
 *
 * The presence answer carries the version each photo is on; the client puts it in the URL; a versioned
 * URL is immutable ONLY when the body served IS that version. The defect these pin is the one the
 * client file's header tells: an old photo kept for ever.
 */
describe('avatar version', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    mockedAxios.isAxiosError.mockImplementation(
      (e: unknown) => !!e && typeof e === 'object' && 'isAxiosError' in e
    );
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('derives the same version from the ETag as MiGallery derives from the asset id', () => {
    expect(avatarVersionOfEtag(`"${ASSET_A}"`)).toBe(VERSION_A);
    expect(avatarVersionOfEtag(`W/"${ASSET_A}"`)).toBe(VERSION_A);
  });

  describe('the presence answer', () => {
    function service(choices?: { noneAmong: (ids: string[]) => Promise<Set<string>> }) {
      const config = {
        get: (name: string, fallback?: string) =>
          name === 'MIGALLERY_AVATAR_API_KEY' ? 'k' : (fallback ?? ''),
      } as unknown as ConfigService;
      return new AvatarService(config, choices as never);
    }

    it('forwards the versions the gallery states, only for ids that have a photo', async () => {
      mockedAxios.get.mockResolvedValue({
        data: { withPhoto: ['a', 'b'], versions: { a: VERSION_A, b: VERSION_B, ghost: VERSION_A } },
      });
      const answer = await service().fetchAvatarPresenceWithVersions(['a', 'b', 'c']);
      expect([...(answer?.present ?? [])]).toEqual(['a', 'b']);
      expect(Object.fromEntries(answer?.versions ?? [])).toEqual({ a: VERSION_A, b: VERSION_B });
    });

    it('an older gallery states none: no version, the list intact', async () => {
      mockedAxios.get.mockResolvedValue({ data: { withPhoto: ['a'] } });
      const answer = await service().fetchAvatarPresenceWithVersions(['a']);
      expect(answer?.present.has('a')).toBe(true);
      expect(answer?.versions.size).toBe(0);
    });

    it('drops a version that is not 16 hex, and says so - it must never reach a URL', async () => {
      mockedAxios.get.mockResolvedValue({
        data: { withPhoto: ['a', 'b'], versions: { a: '../../x', b: 42 } },
      });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const answer = await service().fetchAvatarPresenceWithVersions(['a', 'b']);
      expect(answer?.versions.size).toBe(0);
      expect(warn.mock.calls.some((c) => String(c[0]).includes('unusable version'))).toBe(true);
    });

    it('a member who chose "no photo" loses the photo AND its version', async () => {
      mockedAxios.get.mockResolvedValue({
        data: { withPhoto: ['a', 'b'], versions: { a: VERSION_A, b: VERSION_B } },
      });
      const choices = { noneAmong: async () => new Set(['a']) };
      const answer = await service(choices).fetchAvatarPresenceWithVersions(['a', 'b']);
      expect([...(answer?.present ?? [])]).toEqual(['b']);
      expect([...(answer?.versions.keys() ?? [])]).toEqual(['b']);
    });

    it('the controller adds versions beside withPhoto, and omits them when none were stated', async () => {
      const avatars = service();
      const controller = new UsersController(
        {} as never,
        avatars,
        ...(Array.from({ length: 8 }, () => ({})) as [
          never,
          never,
          never,
          never,
          never,
          never,
          never,
          never,
        ])
      );
      mockedAxios.get.mockResolvedValueOnce({
        data: { withPhoto: ['a'], versions: { a: VERSION_A } },
      });
      expect(await controller.avatarPresence('a')).toEqual({
        withPhoto: ['a'],
        versions: { a: VERSION_A },
      });
      mockedAxios.get.mockResolvedValueOnce({ data: { withPhoto: ['a'] } });
      expect(await controller.avatarPresence('a')).toEqual({ withPhoto: ['a'] });
    });
  });

  describe('the avatar route', () => {
    const ID = 'abcdef0123456789';
    const SECRET = 'the-internal-secret';

    async function ask(outcomes: AvatarOutcome[], v?: string) {
      const queue = [...outcomes];
      const fetchUserAvatar = jest.fn(async () => queue.shift() ?? outcomes[outcomes.length - 1]);
      const forgetStale = jest.fn();
      const controller = new UsersController(
        {} as never,
        { fetchUserAvatar, forgetStale } as unknown as AvatarService,
        ...(Array.from({ length: 8 }, () => ({})) as [
          never,
          never,
          never,
          never,
          never,
          never,
          never,
          never,
        ])
      );
      const res = { set: jest.fn(), status: jest.fn(), end: jest.fn(), send: jest.fn() };
      res.status.mockReturnValue(res);
      process.env.INTERNAL_SECRET = SECRET;
      await controller.getAvatar(
        ID,
        { headers: { 'x-internal-secret': SECRET }, query: v === undefined ? {} : { v } } as never,
        res as never
      );
      const cache = res.set.mock.calls
        .map((c) => c[0] as Record<string, string>)
        .find((h) => h['Cache-Control'])?.['Cache-Control'];
      return { cache, fetchUserAvatar, forgetStale, res };
    }

    const image = (assetId: string): AvatarOutcome => ({
      kind: 'image',
      body: Buffer.from([1]),
      contentType: 'image/webp',
      etag: `"${assetId}"`,
    });

    it('a version that IS the body is immutable, and private (the answer depends on the reader)', async () => {
      const { cache, forgetStale } = await ask([image(ASSET_A)], VERSION_A);
      expect(cache).toBe('private, max-age=31536000, immutable');
      expect(forgetStale).not.toHaveBeenCalled();
    });

    it('a CHANGED photo: the held copy is older than the version asked - dropped, asked again, then immutable', async () => {
      const { cache, forgetStale, fetchUserAvatar } = await ask(
        [image(ASSET_A), image('asset-b:0:1,2,3,4,100,200')],
        VERSION_B
      );
      expect(forgetStale).toHaveBeenCalledWith(ID);
      expect(fetchUserAvatar).toHaveBeenCalledTimes(2);
      expect(cache).toBe('private, max-age=31536000, immutable');
    });

    it('a body that still is not the version is NEVER cached as immutable', async () => {
      const { cache, fetchUserAvatar } = await ask([image(ASSET_A)], VERSION_B);
      expect(fetchUserAvatar).toHaveBeenCalledTimes(2);
      expect(cache).toBe('public, no-cache');
    });

    it('a MALFORMED version is no version: the held copy is never dropped, nothing is pinned', async () => {
      for (const bad of ['x', '../../a', 'ABCDEF0123456789', '0123456789abcdef0']) {
        const { cache, fetchUserAvatar, forgetStale } = await ask([image(ASSET_A)], bad);
        expect(forgetStale).not.toHaveBeenCalled();
        expect(fetchUserAvatar).toHaveBeenCalledTimes(1);
        expect(cache).toBe('public, no-cache');
      }
    });

    it('a body that still is not the version is warned about, ids shortened', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await ask([image(ASSET_A)], VERSION_B);
      const line = warn.mock.calls
        .map((c) => String(c[0]))
        .find((l) => l.includes('[AVATAR_VERSION]'));
      expect(line).toBeDefined();
      expect(line).toContain(VERSION_B.slice(0, 8));
      expect(line).not.toContain(VERSION_B);
    });

    it('no version asked (an installed client): revalidates exactly as before', async () => {
      const { cache, fetchUserAvatar } = await ask([image(ASSET_A)]);
      expect(fetchUserAvatar).toHaveBeenCalledTimes(1);
      expect(cache).toBe('public, no-cache');
    });

    it('a body with no validator cannot prove a version: revalidates', async () => {
      const { cache } = await ask(
        [{ kind: 'image', body: Buffer.from([1]), contentType: 'image/webp' }],
        VERSION_A
      );
      expect(cache).toBe('public, no-cache');
    });

    it('a REMOVED photo is a 404 whatever version was asked: never an image from a cache of ours', async () => {
      const { res, cache } = await ask([{ kind: 'absent' }], VERSION_A);
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.send).not.toHaveBeenCalled();
      expect(cache).not.toContain('immutable');
    });
  });
});
