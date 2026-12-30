/// <reference types="jest" />

import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { GroupsController } from './groups.controller';
import { servedGroupImageMediaId } from '../utils/served-group-image';

/**
 * THE SEALED GROUP PICTURE (owner, 2026-12-30): an encrypted attachment the caller uploaded. Only
 * `fetch` is stubbed, with a small fake of media-service, so the bodies the helpers build decide:
 * ownership is asked of the CALLER, the object is classed `archive` BEFORE the row is written, no
 * public pin is taken, and a replaced picture goes back to the idle clock (a sealed one) or to the
 * delete queue (a public one an older client set).
 */
const GROUP = '00000000-0000-4000-8000-00000000c0a4';
const OWNER = 'u-owner';
const OTHER = 'u-other';
const NEW = '22222222-2222-4222-8222-222222222222';
const OLD = '33333333-3333-4333-8333-333333333333';

describe('setGroupImage with a sealed picture', () => {
  const realFetch = global.fetch;
  let calls: Array<{ url: string; body: Record<string, unknown> }>;
  let order: string[];
  let update: jest.Mock;
  let previous: { id: string; imageMediaId: string | null; imageSealed: boolean };
  let groups: GroupsController;
  let retentionAnswer: () => { ok: boolean; status: number; json: () => Promise<unknown> };

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'sealed-secret';
    calls = [];
    order = [];
    previous = { id: GROUP, imageMediaId: null, imageSealed: false };
    retentionAnswer = () => ({ ok: true, status: 200, json: async () => ({ changed: 1 }) });
    global.fetch = jest.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ url: String(url), body });
      order.push(String(url).replace(/^.*(media|internal)\//, ''));
      if (String(url).includes('internal/owned')) {
        const mine = body.ownerId === OWNER;
        const ids = body.mediaIds as string[];
        return {
          ok: true,
          status: 200,
          json: async () => ({ owned: mine ? ids : [], refused: mine ? [] : ids }),
        };
      }
      if (String(url).includes('retention-class')) return retentionAnswer();
      return { ok: true, status: 200, json: async () => ({}) };
    }) as never;
    update = jest.fn().mockImplementation(async () => {
      order.push('row-write');
      return { affected: 1 };
    });
    const groupRepo = {
      findOne: jest.fn(async () => previous),
      update,
      manager: { transaction: jest.fn() },
    };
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
    jest.spyOn(groups['logger'], 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('the uploader sets it: ownership asked of the caller, classed archive, THEN the row, no pin', async () => {
    await groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true }, OWNER);
    expect(order).toEqual(['owned', 'retention-class', 'row-write']);
    expect(calls[0].body).toMatchObject({ mediaIds: [NEW], ownerId: OWNER });
    expect(calls[1].body).toEqual({ mediaIds: [NEW], retentionClass: 'archive' });
    expect(calls.some((c) => c.url.includes('citation-pin'))).toBe(false);
    expect(update).toHaveBeenCalledWith({ id: GROUP }, { imageMediaId: NEW, imageSealed: true });
  });

  it('a member who did not upload it is refused with a 403 and nothing is classed or written', async () => {
    await expect(
      groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true }, OTHER)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(update).not.toHaveBeenCalled();
    expect(calls.some((c) => c.url.includes('retention-class'))).toBe(false);
  });

  it('an object that cannot be classed is a 503 with no row written', async () => {
    retentionAnswer = () => ({ ok: false, status: 500, json: async () => ({}) });
    await expect(
      groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true }, OWNER)
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(update).not.toHaveBeenCalled();
  });

  it('replacing a SEALED picture hands the old one back to the idle clock, never the public queue', async () => {
    previous = { id: GROUP, imageMediaId: OLD, imageSealed: true };
    await groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true }, OWNER);
    const release = calls.find(
      (c) => c.url.includes('retention-class') && c.body.retentionClass === 'ephemeral'
    );
    expect(release?.body).toEqual({ mediaIds: [OLD], retentionClass: 'ephemeral' });
    expect(calls.some((c) => c.url.includes('queue-delete'))).toBe(false);
  });

  it('replacing a PUBLIC picture (an older client) still goes to the delete queue', async () => {
    previous = { id: GROUP, imageMediaId: OLD, imageSealed: false };
    await groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true }, OWNER);
    const queued = calls.find((c) => c.url.includes('queue-delete'));
    expect(queued?.body).toMatchObject({ mediaIds: [OLD] });
    expect(
      calls.some((c) => c.url.includes('retention-class') && c.body.retentionClass === 'ephemeral')
    ).toBe(false);
  });

  it('removing a sealed picture clears the flag with the id and releases the object', async () => {
    previous = { id: GROUP, imageMediaId: OLD, imageSealed: true };
    await groups.setGroupImage(GROUP, { mediaId: null }, OWNER);
    expect(update).toHaveBeenCalledWith({ id: GROUP }, { imageMediaId: null, imageSealed: false });
    expect(calls.find((c) => c.url.includes('retention-class'))?.body).toEqual({
      mediaIds: [OLD],
      retentionClass: 'ephemeral',
    });
  });

  it('restating the picture the row already names asks and classes nothing again', async () => {
    previous = { id: GROUP, imageMediaId: NEW, imageSealed: true };
    await groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true }, OWNER);
    expect(calls).toHaveLength(0);
  });
});

describe('servedGroupImageMediaId', () => {
  it('serves a public id and never a sealed one', () => {
    expect(servedGroupImageMediaId({ imageMediaId: 'pub', imageSealed: false })).toBe('pub');
    expect(servedGroupImageMediaId({ imageMediaId: 'pub' })).toBe('pub');
    expect(servedGroupImageMediaId({ imageMediaId: 'sealed', imageSealed: true })).toBeNull();
    expect(servedGroupImageMediaId({ imageMediaId: null })).toBeNull();
  });
});

describe('the invite card of a group with a sealed picture', () => {
  it('stays generic: a link holder is no member and holds no key', async () => {
    const { resolveGroupInvitePreview } = await import('../utils/group-invite');
    const future = new Date(Date.now() + 3_600_000);
    const invites = {
      findOne: jest.fn(async () => ({
        token: 't',
        groupId: GROUP,
        revokedAt: null,
        expiresAt: future,
        usesLeft: null,
      })),
    };
    const groupWith = (imageSealed: boolean) => ({
      findOne: jest.fn(async () => ({
        id: GROUP,
        isGroup: true,
        imageMediaId: 'pic',
        imageSealed,
      })),
    });
    const pub = await resolveGroupInvitePreview(invites as never, groupWith(false) as never, 't');
    const sealed = await resolveGroupInvitePreview(invites as never, groupWith(true) as never, 't');
    if (!('imageMediaId' in pub) || !('imageMediaId' in sealed)) throw new Error('refused preview');
    expect(pub.imageMediaId).toBe('pic');
    expect(sealed.imageMediaId).toBeNull();
  });
});
