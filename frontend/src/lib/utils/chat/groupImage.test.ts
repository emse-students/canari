import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyGroupImageFrame,
  boundedRestatedGroupImage,
  groupImageFields,
  groupImageFramePayload,
  groupImageSupersedes,
  parseImageRef,
  readGroupImageFrame,
  restatedGroupImage,
  withDatedGroupImage,
  restatementNeedsServerWord,
  serverPictureStatementOf,
  withRestatedGroupImage,
  type GroupImageRef,
} from './groupImage';
import { BUNDLE_SERVER_TIME_SKEW_MS } from './messageTime';
import type { Conversation } from '$lib/types';

const T = Date.UTC(2026, 11, 30, 9, 0, 0);
const REF: GroupImageRef = {
  key: 'a'.repeat(64),
  iv: 'b'.repeat(24),
  mimeType: 'image/jpeg',
  size: 4096,
  width: 512,
  height: 512,
};

function group(extra: Partial<Conversation> = {}): Conversation {
  return {
    id: 'g1',
    contactName: 'g1',
    name: 'Groupe',
    messages: [],
    lifecycle: 'active',
    mlsStateHex: null,
    unreadCount: 0,
    conversationType: 'group',
    ...extra,
  } as Conversation;
}

describe('readGroupImageFrame', () => {
  it('keeps an encrypted picture: id, key material and the server time', () => {
    expect(readGroupImageFrame({ imageMediaId: 'pic-1', image: REF }, T + 5, T)).toEqual({
      kept: { mediaId: 'pic-1', ref: REF, at: T + 5 },
    });
  });

  it('keeps a PUBLIC picture an older client set (an id and no key material)', () => {
    expect(readGroupImageFrame({ imageMediaId: 'pub-1' }, T, T)).toEqual({
      kept: { mediaId: 'pub-1', at: T },
    });
  });

  it('keeps a removal as a dated statement', () => {
    expect(readGroupImageFrame({ imageMediaId: null }, T, T)).toEqual({
      kept: { mediaId: null, at: T },
    });
  });

  it('REFUSES malformed key material instead of reading the id as a public picture', () => {
    for (const bad of [
      { ...REF, key: 'zz' },
      { ...REF, iv: 'ab' },
      { ...REF, mimeType: 'text/html' },
      { ...REF, size: 0 },
      { ...REF, size: 10 ** 9 },
      'not-an-object',
    ]) {
      expect(readGroupImageFrame({ imageMediaId: 'pic-1', image: bad }, T, T)).toEqual({
        refused: 'bad-ref',
      });
    }
  });

  it('refuses an id that is not a media id (it is concatenated into a route)', () => {
    expect(readGroupImageFrame({ imageMediaId: '../x', image: REF }, T, T)).toEqual({
      refused: 'not-an-id',
    });
  });

  it('refuses a statement nothing can date, and one the server stamped far from the signed time', () => {
    expect(readGroupImageFrame({ imageMediaId: 'p' }, undefined, T)).toEqual({
      refused: 'no-server-time',
    });
    expect(readGroupImageFrame({ imageMediaId: 'p' }, T, undefined)).toEqual({
      refused: 'no-signed-time',
    });
    expect(
      readGroupImageFrame({ imageMediaId: 'p' }, T + BUNDLE_SERVER_TIME_SKEW_MS + 1, T)
    ).toEqual({ refused: 'server-time-out-of-bound' });
    expect(readGroupImageFrame(null, T, T)).toEqual({ refused: 'not-a-statement' });
  });
});

describe('groupImageSupersedes', () => {
  it('any dated statement beats an undated picture', () => {
    expect(groupImageSupersedes({ mediaId: 'a', at: 1 }, group({ imageMediaId: 'srv' }))).toBe(
      true
    );
  });

  it('the later server time wins, in whichever order the frames are read', () => {
    const older = { mediaId: 'a', ref: REF, at: T };
    const newer = { mediaId: 'b', ref: REF, at: T + 1 };
    const heldNewer = group({ imageMediaId: 'b', imageAt: T + 1 });
    const heldOlder = group({ imageMediaId: 'a', imageAt: T });
    expect(groupImageSupersedes(older, heldNewer)).toBe(false);
    expect(groupImageSupersedes(newer, heldOlder)).toBe(true);
  });

  it('a tie goes to the larger id, so two devices reach the same answer', () => {
    const a = { mediaId: 'a', at: T };
    const b = { mediaId: 'b', at: T };
    expect(groupImageSupersedes(b, group({ imageMediaId: 'a', imageAt: T }))).toBe(true);
    expect(groupImageSupersedes(a, group({ imageMediaId: 'b', imageAt: T }))).toBe(false);
  });

  it('a removal is ordered like a statement: an older picture never walks it back', () => {
    const removed = group({ imageMediaId: null, imageAt: T + 10 });
    expect(groupImageSupersedes({ mediaId: 'a', ref: REF, at: T }, removed)).toBe(false);
  });
});

describe('withDatedGroupImage', () => {
  it('writes the id, the key material and the date together', () => {
    const out = withDatedGroupImage(group(), { mediaId: 'pic', ref: REF, at: T });
    expect('row' in out && out.row).toMatchObject({
      imageMediaId: 'pic',
      imageRef: REF,
      imageAt: T,
    });
  });

  it('a public or removal statement REMOVES the key material the row held', () => {
    const held = group({ imageMediaId: 'pic', imageRef: REF, imageAt: T });
    const out = withDatedGroupImage(held, { mediaId: null, at: T + 1 });
    expect('row' in out && out.row.imageRef).toBeUndefined();
    expect('row' in out && out.row.imageMediaId).toBeNull();
  });

  it('is refused for a direct chat, and skipped when not newer', () => {
    expect(
      withDatedGroupImage(group({ conversationType: 'direct' }), { mediaId: 'p', at: T })
    ).toEqual({
      skipped: 'not-a-group',
    });
    expect(
      withDatedGroupImage(group({ imageMediaId: 'p', imageAt: T + 1 }), { mediaId: 'q', at: T })
    ).toEqual({ skipped: 'not-newer' });
  });
});

describe('the join push restatement', () => {
  it('restates nothing for a picture no frame dated, and everything for a dated one', () => {
    expect(restatedGroupImage(group({ imageMediaId: 'srv' }))).toBeUndefined();
    expect(restatedGroupImage(group({ imageMediaId: 'pic', imageRef: REF, imageAt: T }))).toEqual({
      mediaId: 'pic',
      at: T,
      image: REF,
    });
    expect(restatedGroupImage(group({ imageMediaId: null, imageAt: T }))).toEqual({
      mediaId: null,
      at: T,
    });
  });

  it('is bounded by the push: a date after the bundle was not given by the server', () => {
    const raw = { mediaId: 'pic', at: T + 10, image: REF };
    expect(boundedRestatedGroupImage(raw, T)).toEqual({ refused: 'after-the-push' });
    expect(boundedRestatedGroupImage(raw, undefined)).toEqual({ refused: 'no-server-time' });
    expect(boundedRestatedGroupImage(raw, T + 10)).toEqual({
      kept: { mediaId: 'pic', ref: REF, at: T + 10 },
    });
    expect(boundedRestatedGroupImage({ ...raw, image: { key: 'x' } }, T + 10)).toEqual({
      refused: 'bad-ref',
    });
  });

  it('a restatement follows the SAME order as a frame: a newer date wins over an older dated row', () => {
    const next = { mediaId: 'pic', ref: REF, at: T };
    // THE RE-ADMITTED DEVICE (offline past the queue's retention): it holds an older dated picture
    // and the newer statement can reach it only from a member's restatement.
    const server = { mediaId: 'pic', at: T };
    const taken = withRestatedGroupImage(
      group({ imageMediaId: 'x', imageAt: T - 5 }),
      next,
      server
    );
    expect('row' in taken && taken.row).toMatchObject({ imageMediaId: 'pic', imageAt: T });
    // An UNDATED row follows the ordinary order and needs nobody's word.
    expect('row' in withRestatedGroupImage(group({ imageMediaId: 'srv' }), next, null)).toBe(true);
  });

  it('over a DATED row a restatement needs the server to hold that very statement', () => {
    const next = { mediaId: 'pic', ref: REF, at: T };
    const dated = group({ imageMediaId: 'x', imageAt: T - 5 });
    // The forged one: a member's own upload dated just below the push, the server holding another.
    for (const server of [null, { mediaId: 'other', at: T }, { mediaId: 'pic', at: T - 1 }]) {
      expect(withRestatedGroupImage(dated, next, server)).toEqual({ skipped: 'not-the-servers' });
    }
    expect(restatementNeedsServerWord(dated, next)).toBe(true);
    // An undated row needs it too (below); only a restatement the order would not take needs none.
    expect(restatementNeedsServerWord(group({ imageMediaId: 'x', imageAt: T + 5 }), next)).toBe(
      false
    );
  });

  // THE UNDATED ROW THE REVIEW NAMED: a newcomer's row (or one the list sync stripped) has no date, and
  // the plain order took ANY restatement dated before the push - a forged date then blocked the honest ones.
  it('over an UNDATED row too, a restatement is checked against a dated server statement', () => {
    const next = { mediaId: 'pic', ref: REF, at: T };
    const undated = group({ imageMediaId: 'srv' });
    expect(restatementNeedsServerWord(undated, next)).toBe(true);
    expect(withRestatedGroupImage(undated, next, { mediaId: 'other', at: T - 1 })).toEqual({
      skipped: 'not-the-servers',
    });
    expect('row' in withRestatedGroupImage(undated, next, { mediaId: 'pic', at: T })).toBe(true);
    // The server holding none (a picture no statement ever dated): nothing to check against.
    expect('row' in withRestatedGroupImage(undated, next, null)).toBe(true);
  });

  it('an older or equal restatement never beats a frame this device read', () => {
    const next = { mediaId: 'pic', ref: REF, at: T };
    expect(
      withRestatedGroupImage(group({ imageMediaId: 'x', imageAt: T + 5 }), next, null)
    ).toEqual({
      skipped: 'not-newer',
    });
    expect(withRestatedGroupImage(group({ imageMediaId: 'zzz', imageAt: T }), next, null)).toEqual({
      skipped: 'not-newer',
    });
  });
});

describe('applyGroupImageFrame and the stored forms', () => {
  it('reads and applies one frame in one call', () => {
    const out = applyGroupImageFrame(group(), { imageMediaId: 'pic', image: REF }, T, T);
    expect('row' in out && out.row.imageRef).toEqual(REF);
    expect(applyGroupImageFrame(group(), { imageMediaId: 'pic', image: {} }, T, T)).toEqual({
      refused: 'bad-ref',
    });
  });

  it('the frame payload names the id and the key, a removal only a null id', () => {
    expect(groupImageFramePayload({ mediaId: 'pic', ref: REF })).toEqual({
      imageMediaId: 'pic',
      image: REF,
    });
    expect(groupImageFramePayload(null)).toEqual({ imageMediaId: null });
  });

  it('a stored key is validated on the way out, and kept only beside a picture id', () => {
    expect(parseImageRef(JSON.stringify(REF))).toEqual(REF);
    expect(parseImageRef(REF)).toEqual(REF);
    expect(parseImageRef('{not json')).toBeUndefined();
    expect(parseImageRef(JSON.stringify({ ...REF, key: 'short' }))).toBeUndefined();
    expect(groupImageFields('pic', REF, T)).toEqual({ imageAt: T, imageRef: REF });
    expect(groupImageFields(null, REF, T)).toEqual({ imageAt: T });
    expect(groupImageFields('pic', undefined, 0)).toEqual({});
  });
});

describe('serverPictureStatementOf', () => {
  afterEach(() => vi.restoreAllMocks());
  const listing = (rows: unknown[]) => ({ getUserGroups: async () => rows as never });

  it('a seat still awaiting admission is an EXPECTED case: warn, nothing taken, no error line', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await serverPictureStatementOf(
      listing([{ groupId: 'g1', awaitingAdmission: true, imageAt: T, imageStatementId: 'm1' }]),
      'u1',
      'g1'
    );
    expect(out).toBe('failed');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
  });

  it('an ACTIVE seat the list does not name stays an error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await serverPictureStatementOf(listing([{ groupId: 'other' }]), 'u1', 'g1');
    expect(out).toBe('failed');
    expect(error).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('an admitted seat yields the dated statement', async () => {
    const out = await serverPictureStatementOf(
      listing([{ groupId: 'g1', awaitingAdmission: false, imageAt: T, imageStatementId: 'm1' }]),
      'u1',
      'g1'
    );
    expect(out).toEqual({ mediaId: 'm1', at: T });
  });
});
