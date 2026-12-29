// @vitest-environment happy-dom
/**
 * The device copy of the new-post composer's media over a real IndexedDB (fake-indexeddb): what a
 * killed app brings back, what a smaller list replaces, what another account never reads, and what
 * sign-out erases.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMPOSER_MEDIA_MAX_BYTES,
  composerMediaDbName,
  eraseComposerMedia,
  loadCommentPicture,
  loadComposerMedia,
  saveCommentPicture,
  saveComposerMedia,
} from './composerMediaStore';

let n = 0;
let user = '';

/** The stored list; a failed read throws so a test never reads a null as an empty copy. */
async function stored(u: string): Promise<File[]> {
  const r = await loadComposerMedia(u);
  if (r === null) throw new Error('the device copy could not be read');
  return r;
}

const file = (name: string, text = 'bytes', type = 'image/jpeg') =>
  new File([text], name, { type, lastModified: 1_700_000_000_000 });

beforeEach(() => {
  user = `media-user-${++n}`;
  localStorage.setItem('canari_saved_user', user);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  localStorage.removeItem('canari_saved_user');
  vi.restoreAllMocks();
});

describe('composer media device copy', () => {
  it('brings back the files that were saved, bytes and names included', async () => {
    expect(
      await saveComposerMedia(user, [file('a.jpg', 'AAA'), file('b.pdf', 'BB', 'application/pdf')])
    ).toBe('saved');
    const back = await stored(user);
    expect(back.map((f) => [f.name, f.type, f.size, f.lastModified])).toEqual([
      ['a.jpg', 'image/jpeg', 3, 1_700_000_000_000],
      ['b.pdf', 'application/pdf', 2, 1_700_000_000_000],
    ]);
    expect(await back[0].text()).toBe('AAA');
  });

  it('replaces the whole list on every save and deletes it on an empty one', async () => {
    await saveComposerMedia(user, [file('a.jpg'), file('b.jpg')]);
    await saveComposerMedia(user, [file('c.jpg')]);
    expect((await stored(user)).map((f) => f.name)).toEqual(['c.jpg']);
    expect(await saveComposerMedia(user, [])).toBe('cleared');
    expect(await loadComposerMedia(user)).toEqual([]);
  });

  it('does not copy a list above the bound, and drops the older copy so it never resurrects', async () => {
    await saveComposerMedia(user, [file('old.jpg')]);
    const big = file('big.mp4', 'x');
    Object.defineProperty(big, 'size', { value: COMPOSER_MEDIA_MAX_BYTES + 1 });
    expect(await saveComposerMedia(user, [big])).toBe('too-large');
    expect(await loadComposerMedia(user)).toEqual([]);
  });

  it('writes and reads nothing for an account that is not the one signed in', async () => {
    await saveComposerMedia(user, [file('mine.jpg')]);
    const other = `${user}-other`;
    expect(await saveComposerMedia(other, [file('x.jpg')])).toBe('account-gone');
    expect(await loadComposerMedia(other)).toBeNull();
    localStorage.setItem('canari_saved_user', other);
    // The other account has its own database: never the first one's files.
    expect(await loadComposerMedia(other)).toEqual([]);
  });

  it('erases the database at sign-out, and a late save cannot bring it back', async () => {
    await saveComposerMedia(user, [file('a.jpg')]);
    await eraseComposerMedia(user, 'signed out');
    localStorage.removeItem('canari_saved_user');
    expect(await saveComposerMedia(user, [file('late.jpg')])).toBe('account-gone');
    const names = (await indexedDB.databases()).map((d) => d.name);
    expect(names).not.toContain(composerMediaDbName(user));
  });

  it('a save in flight at sign-out leaves no database and no record', async () => {
    const slow = file('slow.jpg', 'SLOW');
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(slow, 'arrayBuffer').mockImplementation(async () => {
      await gate;
      return new TextEncoder().encode('SLOW').buffer as ArrayBuffer;
    });
    const saving = saveComposerMedia(user, [slow]);
    // Sign-out while the bytes are still being read.
    await eraseComposerMedia(user, 'signed out');
    localStorage.removeItem('canari_saved_user');
    release();
    expect(await saving).toBe('account-gone');
    const names = (await indexedDB.databases()).map((d) => d.name);
    expect(names).not.toContain(composerMediaDbName(user));
    localStorage.setItem('canari_saved_user', user);
    expect(await loadComposerMedia(user)).toEqual([]);
  });

  it('an erase while the same account stays signed in still refuses the older save', async () => {
    const slow = file('slow.jpg', 'SLOW');
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(slow, 'arrayBuffer').mockImplementation(async () => {
      await gate;
      return new ArrayBuffer(4);
    });
    const saving = saveComposerMedia(user, [slow]);
    await eraseComposerMedia(user, 'wipe');
    release();
    expect(await saving).toBe('account-gone');
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain(
      composerMediaDbName(user)
    );
  });

  it('tells a failed read (null) from nothing stored (empty)', async () => {
    expect(await loadComposerMedia(user)).toEqual([]);
    const fresh = `${user}-fresh`;
    localStorage.setItem('canari_saved_user', fresh);
    const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('private browsing');
    });
    expect(await loadComposerMedia(fresh)).toBeNull();
    open.mockRestore();
  });
});

describe('comment picture device copy', () => {
  it('brings back the picture of one post with its size, and nothing for another post', async () => {
    const dims = { width: 320, height: 200 };
    expect(
      await saveCommentPicture(user, 'post-1', { file: file('g.gif', 'GIF', 'image/gif'), dims })
    ).toBe('saved');
    const back = await loadCommentPicture(user, 'post-1');
    expect(back && (await back.file.text())).toBe('GIF');
    expect(back?.dims).toEqual(dims);
    expect(await loadCommentPicture(user, 'post-2')).toBeUndefined();
  });

  it('keeps the composer media and the comment picture apart, and forgets on null', async () => {
    await saveComposerMedia(user, [file('a.jpg')]);
    await saveCommentPicture(user, 'post-1', { file: file('c.jpg') });
    expect((await stored(user)).map((f) => f.name)).toEqual(['a.jpg']);
    expect(await saveCommentPicture(user, 'post-1', null)).toBe('cleared');
    expect(await loadCommentPicture(user, 'post-1')).toBeUndefined();
    expect((await stored(user)).map((f) => f.name)).toEqual(['a.jpg']);
  });

  it('is erased at sign-out like the rest of the database', async () => {
    await saveCommentPicture(user, 'post-1', { file: file('c.jpg') });
    await eraseComposerMedia(user, 'test');
    expect(await loadCommentPicture(user, 'post-1')).toBeUndefined();
  });
});

describe('saves of one record', () => {
  it('are applied in the order they were made, so a quick forget is not overtaken by a put', async () => {
    const big = new File([new Uint8Array(2_000_000)], 'big.jpg', { type: 'image/jpeg' });
    const first = saveCommentPicture(user, 'post-9', { file: big });
    const second = saveCommentPicture(user, 'post-9', null);
    await Promise.all([first, second]);
    expect(await loadCommentPicture(user, 'post-9')).toBeUndefined();
  });
});
