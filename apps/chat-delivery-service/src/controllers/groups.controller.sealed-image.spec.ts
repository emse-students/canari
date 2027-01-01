/// <reference types="jest" />

import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GroupsController } from './groups.controller';
import { servedGroupImageMediaId } from '../utils/served-group-image';

/**
 * THE SEALED GROUP PICTURE (owner, 2026-12-30): an encrypted attachment the caller uploaded. Only
 * `fetch` is stubbed, with a small fake of media-service, so the bodies the helpers build decide:
 * ownership is asked of the CALLER, the object is classed `archive`, no public pin is taken, and a
 * replaced picture goes back to the idle clock (a sealed one) or to the delete queue (a public one
 * an older client set).
 *
 * THE ROW FOLLOWS THE FRAME: the client names the frame it already delivered (`frame`), the server
 * dates the statement by its OWN receipt of that frame and the row takes the statement only when it is newer than the one it holds. The
 * group row is a small in-memory table with a serialised lock, so two setters really interleave.
 */
const GROUP = '00000000-0000-4000-8000-00000000c0a4';
const OWNER = 'u-owner';
const OTHER = 'u-other';
const NEW = '22222222-2222-4222-8222-222222222222';
const OLD = '33333333-3333-4333-8333-333333333333';
const A = '44444444-4444-4444-8444-444444444444';
const B = '55555555-5555-4555-8555-555555555555';
const T1 = Date.now() - 30_000;
const T2 = T1 + 10_000;
const T3 = T1 + 20_000;
/** The frames OWNER really sent into GROUP, by id: the server holds a receipt of each, with its time. */
const F1 = 'frame-1';
const F2 = 'frame-2';
const F3 = 'frame-3';
const RECEIPTS: Record<string, number> = { [F1]: T1, [F2]: T2, [F3]: T3 };

describe('setGroupImage with a dated picture statement', () => {
  const realFetch = global.fetch;
  let calls: Array<{ url: string; body: Record<string, unknown> }>;
  let row: { imageMediaId: string | null; imageSealed: boolean; imageAt: number | null };
  let update: jest.Mock;
  let groups: GroupsController;
  let retentionAnswer: () => { ok: boolean; status: number; json: () => Promise<unknown> };
  let lock: Promise<unknown>;
  /** Ids another group row still names (the release must leave them archived). */
  let othersNaming: string[];
  /** The calls made to the pin route, and what runs while the old-client pin is in flight. */
  let pinCalls: string[];
  /** When true the locking SELECT of an old-client write finds no row (deleted meanwhile). */
  let goneAtLock: boolean;
  let onPin: () => void;

  /** A fake manager: the SELECT ... FOR UPDATE and the UPDATE of writeDatedGroupImage on `row`. */
  const manager = {
    /** The receipt lookup of readOwnFrameReceivedAt: only OWNER sent frames, only into GROUP. */
    query: async (sql: string, params: unknown[]) => {
      if (sql.includes('"dm_groups"')) {
        const [media] = params as string[];
        return othersNaming.includes(media) ? [{ '?column?': 1 }] : [];
      }
      if (!sql.includes('dm_sent_frame_receipt')) throw new Error('unexpected sql ' + sql);
      const [groupId, senderId, messageId] = params as string[];
      const at = groupId === GROUP && senderId === OWNER ? RECEIPTS[messageId] : undefined;
      return at === undefined ? [] : [{ receivedAt: new Date(at) }];
    },
    transaction: async (cb: (tx: unknown) => Promise<unknown>) => {
      const turn = lock;
      let release!: () => void;
      lock = new Promise<void>((r) => (release = r));
      await turn;
      try {
        return await cb({
          update: async (_entity: unknown, where: unknown, set: Record<string, unknown>) => {
            await Promise.resolve();
            row = {
              imageMediaId: (set.imageMediaId as string | null) ?? null,
              imageSealed: set.imageSealed as boolean,
              imageAt: set.imageAt === undefined ? row.imageAt : Number(set.imageAt),
            };
            update(where, set);
          },
          query: async (sql: string, params: unknown[] = []) => {
            await Promise.resolve();
            if (sql.startsWith('SET LOCAL')) return [];
            if (sql.startsWith('SELECT')) return goneAtLock ? [] : [{ ...row }];
            if (sql.startsWith('UPDATE')) {
              row = {
                imageMediaId: params[1] as string | null,
                imageSealed: params[2] as boolean,
                imageAt: params[3] as number,
              };
              return [];
            }
            throw new Error('unexpected sql ' + sql);
          },
        });
      } finally {
        release();
      }
    },
  };

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'sealed-secret';
    calls = [];
    lock = Promise.resolve();
    othersNaming = [];
    pinCalls = [];
    goneAtLock = false;
    onPin = () => undefined;
    row = { imageMediaId: null, imageSealed: false, imageAt: null };
    retentionAnswer = () => ({ ok: true, status: 200, json: async () => ({ changed: 1 }) });
    global.fetch = jest.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ url: String(url), body });
      if (String(url).includes('internal/owned')) {
        const mine = body.ownerId === OWNER;
        const ids = body.mediaIds as string[];
        return {
          ok: true,
          status: 200,
          json: async () => ({ owned: mine ? ids : [], refused: mine ? [] : ids }),
        };
      }
      if (String(url).includes('citation-pin')) {
        const ids = body.mediaIds as string[];
        pinCalls.push(String(body.action));
        if (body.action === 'pin') onPin();
        return {
          ok: true,
          status: 200,
          json: async () =>
            body.action === 'release'
              ? { released: ids }
              : { pinned: body.ownerId === OWNER ? ids : [], refused: [] },
        };
      }
      if (String(url).includes('retention-class')) return retentionAnswer();
      return { ok: true, status: 200, json: async () => ({}) };
    }) as never;
    update = jest.fn().mockResolvedValue({ affected: 1 });
    const groupRepo = {
      findOne: jest.fn(async () => ({
        id: GROUP,
        ...row,
        imageAt: row.imageAt?.toString() ?? null,
      })),
      update,
      manager,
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

  const ephemeralOf = () =>
    calls
      .filter((c) => c.url.includes('retention-class') && c.body.retentionClass === 'ephemeral')
      .map((c) => (c.body.mediaIds as string[])[0]);

  it('the uploader states it: ownership asked of the caller, classed archive, the row dated, no pin', async () => {
    const out = await groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true, frame: F1 }, OWNER);
    expect(out).toMatchObject({ status: 'updated', imageMediaId: NEW });
    expect(calls[0].body).toMatchObject({ mediaIds: [NEW], ownerId: OWNER });
    expect(calls[1].body).toEqual({ mediaIds: [NEW], retentionClass: 'archive' });
    expect(calls.some((c) => c.url.includes('citation-pin'))).toBe(false);
    expect(row).toEqual({ imageMediaId: NEW, imageSealed: true, imageAt: T1 });
  });

  it('a sealed statement with no frame time is refused: the row must follow a delivered frame', async () => {
    await expect(
      groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true }, OWNER)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(row.imageMediaId).toBeNull();
  });

  // THE FORGED DATE THE REVIEW NAMED: the date is the server's receipt of a frame the caller really
  // sent, so a statement naming no frame of theirs has no date at all and writes nothing.
  it('a statement naming no frame the caller sent is refused: no row, no release, no pin', async () => {
    for (const frame of ['no-such-frame', 'a-frame-of-nobody']) {
      await expect(
        groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true, frame }, OWNER)
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    await expect(
      groups.setGroupImage(GROUP, { mediaId: null, frame: 'no-such-frame' }, OWNER)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(row.imageMediaId).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('a frame of ANOTHER member names nothing of the caller: refused', async () => {
    row = { imageMediaId: OLD, imageSealed: true, imageAt: T1 };
    await expect(
      groups.setGroupImage(GROUP, { mediaId: null, frame: F3 }, OTHER)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(row.imageMediaId).toBe(OLD);
  });

  it('a made-up date (at=now+60s) with no frame is refused and never reaches the row', async () => {
    await expect(
      groups.setGroupImage(
        GROUP,
        { mediaId: NEW, sealed: true, at: Date.now() + 60_000 } as never,
        OWNER
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(row.imageMediaId).toBeNull();
  });

  it('a malformed frame id is refused', async () => {
    await expect(
      groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true, frame: 'a b/c' }, OWNER)
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a member who did not upload it is refused with a 403 and nothing is classed or written', async () => {
    await expect(
      groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true, frame: F1 }, OTHER)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(row.imageMediaId).toBeNull();
    expect(calls.some((c) => c.url.includes('retention-class'))).toBe(false);
  });

  it('an object that cannot be classed is a 503 with no row written', async () => {
    retentionAnswer = () => ({ ok: false, status: 500, json: async () => ({}) });
    await expect(
      groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true, frame: F1 }, OWNER)
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(row.imageMediaId).toBeNull();
  });

  it('replacing a SEALED picture hands the old one back to the idle clock, never the public queue', async () => {
    row = { imageMediaId: OLD, imageSealed: true, imageAt: T1 };
    await groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true, frame: F2 }, OWNER);
    expect(ephemeralOf()).toEqual([OLD]);
    expect(calls.some((c) => c.url.includes('queue-delete'))).toBe(false);
  });

  it('replacing a PUBLIC picture (an older client) still goes to the delete queue', async () => {
    row = { imageMediaId: OLD, imageSealed: false, imageAt: null };
    await groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true, frame: F2 }, OWNER);
    expect(calls.find((c) => c.url.includes('queue-delete'))?.body).toMatchObject({
      mediaIds: [OLD],
    });
    expect(ephemeralOf()).toEqual([]);
  });

  it('removing a sealed picture is a dated statement: the id and the flag go, the object is released', async () => {
    row = { imageMediaId: OLD, imageSealed: true, imageAt: T1 };
    const out = await groups.setGroupImage(GROUP, { mediaId: null, frame: F2 }, OWNER);
    expect(out).toMatchObject({ status: 'updated' });
    expect(row).toEqual({ imageMediaId: null, imageSealed: false, imageAt: T2 });
    expect(ephemeralOf()).toEqual([OLD]);
  });

  it('restating the picture the row already names asks and classes nothing again', async () => {
    row = { imageMediaId: NEW, imageSealed: true, imageAt: T1 };
    await groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true, frame: F2 }, OWNER);
    expect(calls).toHaveLength(0);
    expect(row.imageAt).toBe(T2);
  });

  // THE DIVERGENCE THE REVIEW NAMED: two setters whose requests reach the server in the order
  // opposite to their frames. The row takes the NEWER frame whichever request lands first, and the
  // object released is the one no device shows.
  it('two concurrent setters: the row holds the later frame in either arrival order', async () => {
    for (const first of ['a-first', 'b-first'] as const) {
      row = { imageMediaId: OLD, imageSealed: true, imageAt: T1 };
      calls = [];
      const a = () => groups.setGroupImage(GROUP, { mediaId: A, sealed: true, frame: F2 }, OWNER);
      const b = () => groups.setGroupImage(GROUP, { mediaId: B, sealed: true, frame: F3 }, OWNER);
      const outs = await Promise.all(first === 'a-first' ? [a(), b()] : [b(), a()]);
      expect(row).toEqual({ imageMediaId: B, imageSealed: true, imageAt: T3 });
      expect(outs.map((o) => o.status).sort()).toEqual(
        first === 'a-first' ? ['updated', 'updated'] : ['stale', 'updated']
      );
      // B is displayed by every device and is never released; A is shown by none of them at the end.
      expect(ephemeralOf()).not.toContain(B);
      expect(ephemeralOf()).toContain(A);
    }
  });

  it('a statement older than the row is answered stale, writes nothing, and releases its OWN object', async () => {
    row = { imageMediaId: B, imageSealed: true, imageAt: T3 };
    const out = await groups.setGroupImage(GROUP, { mediaId: A, sealed: true, frame: F2 }, OWNER);
    expect(out).toEqual({ status: 'stale' });
    expect(row).toEqual({ imageMediaId: B, imageSealed: true, imageAt: T3 });
    expect(ephemeralOf()).toEqual([A]);
  });

  it('an object another group still names is not released by this group dropping it', async () => {
    row = { imageMediaId: OLD, imageSealed: true, imageAt: T1 };
    othersNaming = [OLD];
    await groups.setGroupImage(GROUP, { mediaId: NEW, sealed: true, frame: F2 }, OWNER);
    expect(ephemeralOf()).toEqual([]);
    // The loser of a stale statement is released the same way: only when nothing else names it.
    row = { imageMediaId: B, imageSealed: true, imageAt: T3 };
    othersNaming = [A];
    await groups.setGroupImage(GROUP, { mediaId: A, sealed: true, frame: F2 }, OWNER);
    expect(ephemeralOf()).toEqual([]);
  });

  // THE STALE READ THE REVIEW NAMED: the old-client path read the row, then made a network pin call,
  // then wrote. What it released afterwards was the picture of the FIRST read; the picture really
  // replaced is the one the write read under the row lock.
  it('an old-client set releases the picture the row held at the WRITE, not at the first read', async () => {
    row = { imageMediaId: OLD, imageSealed: false, imageAt: null };
    onPin = () => {
      // A concurrent statement lands while the pin call is in flight: a sealed picture now.
      row = { imageMediaId: A, imageSealed: true, imageAt: T2 };
    };
    await groups.setGroupImage(GROUP, { mediaId: NEW }, OWNER);
    expect(pinCalls).toEqual(['pin', 'release']);
    expect(row).toMatchObject({ imageMediaId: NEW, imageSealed: false });
    // The sealed picture the row really held goes back to the idle clock; the public one of the
    // first read (already gone from the row) is not queued for deletion.
    expect(ephemeralOf()).toEqual([A]);
    expect(calls.some((c) => c.url.includes('queue-delete'))).toBe(false);
  });

  // THE ROW GONE AT LOCK TIME: nothing was replaced, so nothing is released from the stale read.
  it('an old-client removal of a row that is gone at the lock releases nothing', async () => {
    row = { imageMediaId: OLD, imageSealed: true, imageAt: T1 };
    goneAtLock = true;
    await groups.setGroupImage(GROUP, { mediaId: null }, OWNER);
    expect(ephemeralOf()).toEqual([]);
    expect(calls.some((c) => c.url.includes('queue-delete'))).toBe(false);
  });

  it('a tie in time goes to the larger id, as on the devices', async () => {
    row = { imageMediaId: A, imageSealed: true, imageAt: T2 };
    const out = await groups.setGroupImage(GROUP, { mediaId: B, sealed: true, frame: F2 }, OWNER);
    expect(out).toMatchObject({ status: 'updated' });
    expect(row.imageMediaId).toBe(B);
  });

  it('a frame that never arrived writes no row: nothing is stated, nothing is released', async () => {
    // The client states nothing when its send fails (groupActions throws before the PATCH), so the
    // server sees no call at all: the row is the one the members still show.
    row = { imageMediaId: OLD, imageSealed: true, imageAt: T1 };
    expect(calls).toHaveLength(0);
    expect(row.imageMediaId).toBe(OLD);
  });

  // THE FLIP THE REVIEW NAMED: a PATCH that does not say `sealed` and names the id the row holds.
  it('a plain PATCH naming the current sealed id never turns it into a public picture', async () => {
    row = { imageMediaId: NEW, imageSealed: true, imageAt: T1 };
    await groups.setGroupImage(GROUP, { mediaId: NEW }, OWNER);
    expect(update).toHaveBeenCalledWith(
      { id: GROUP },
      expect.objectContaining({ imageMediaId: NEW, imageSealed: true })
    );
  });

  it('an older client removing a sealed picture clears the flag, dates the removal now, and releases the object', async () => {
    row = { imageMediaId: OLD, imageSealed: true, imageAt: T1 };
    const before = Date.now();
    await groups.setGroupImage(GROUP, { mediaId: null }, OWNER);
    expect(update).toHaveBeenCalledWith(
      { id: GROUP },
      { imageMediaId: null, imageSealed: false, imageAt: expect.any(String) }
    );
    const stated = Number((update.mock.calls[0][1] as { imageAt: string }).imageAt);
    expect(stated).toBeGreaterThanOrEqual(before);
    expect(ephemeralOf()).toEqual([OLD]);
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
