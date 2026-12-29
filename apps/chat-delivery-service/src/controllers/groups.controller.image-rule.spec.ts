/// <reference types="jest" />

import { ForbiddenException } from '@nestjs/common';
import { GroupsController } from './groups.controller';

/**
 * THE GROUP PICTURE RULE, END TO END THROUGH THE REAL HELPERS.
 *
 * `groups.controller.authz.spec.ts` mocks the ownership helper to test membership. This file does
 * not: it stubs only `fetch`, with a small fake of media-service's `citation-pin`, so the request bodies the helpers build are what decides - the
 * caller id travels as `ownerId`, the pin is taken BEFORE the write and released after it with the same token, and an image somebody
 * else uploaded is a 403 with nothing written.
 */
const GROUP = '00000000-0000-4000-8000-00000000c0a3';
const OWNER = 'u-owner';
const OTHER = 'u-other';
const IMAGE = '11111111-1111-4111-8111-111111111111';

describe('setGroupImage through the real ownership and claim helpers', () => {
  const realFetch = global.fetch;
  let calls: Array<{ url: string; body: Record<string, unknown> }>;
  let update: jest.Mock;
  let groups: GroupsController;

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'rule-secret';
    calls = [];
    global.fetch = jest.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ url: String(url), body });
      // media-service: only OWNER uploaded IMAGE.
      const mine = body.ownerId === OWNER && (body.mediaIds as string[]).includes(IMAGE);
      return {
        ok: true,
        status: 200,
        json: async () =>
          body.action === 'release'
            ? { released: [IMAGE] }
            : { pinned: mine ? [IMAGE] : [], refused: mine ? [] : [IMAGE] },
      };
    }) as never;
    update = jest.fn().mockResolvedValue({ affected: 1 });
    const tx = { query: jest.fn(), update: jest.fn(async () => update()) };
    const groupRepo = {
      findOne: jest.fn(async () => ({ id: GROUP, imageMediaId: null })),
      update,
      manager: { transaction: async (cb: (t: unknown) => unknown) => cb(tx) },
    };
    update.mockImplementation(async () => ({ affected: 1 }));
    tx.update = jest.fn(async (...args: unknown[]) => update(...args)) as never;
    const seatRepo = {
      findOne: jest.fn(async () => ({ id: 's', groupId: GROUP, awaitingAdmission: false })),
      count: jest.fn(async () => 1),
    };
    const deviceRepo = { findOne: jest.fn(async () => null), count: jest.fn(async () => 0) };
    groups = new GroupsController(
      groupRepo as never,
      deviceRepo as never,
      seatRepo as never,
      {} as never,
      { del: jest.fn() } as never,
      {} as never
    );
    jest.spyOn(groups['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(groups['logger'], 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('the uploader may set it: pin, write, release with the same token', async () => {
    await groups.setGroupImage(GROUP, { mediaId: IMAGE }, OWNER);
    expect(
      calls.map((c) => `${c.url.replace(/^.*internal\//, '')}:${String(c.body.action)}`)
    ).toEqual(['citation-pin:pin', 'citation-pin:release']);
    expect(calls[0].body).toMatchObject({ mediaIds: [IMAGE], ownerId: OWNER });
    expect(calls[1].body.token).toBe(calls[0].body.token);
    expect(update).toHaveBeenCalledWith(expect.anything(), { id: GROUP }, { imageMediaId: IMAGE });
  });

  it('a member who did not upload it is refused with a 403 and nothing is written', async () => {
    await expect(groups.setGroupImage(GROUP, { mediaId: IMAGE }, OTHER)).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(update).not.toHaveBeenCalled();
  });
});
