// @vitest-environment happy-dom
/**
 * AN ATTACHMENT'S NAME IS WRITTEN ONCE, AND A RECORDING IS NOT WRITTEN AT ALL.
 *
 * Two things measured on the Mi 9T on 2026-09-09, both in the composer's pending-attachment strip.
 *
 * THE NAME WAS PAINTED TWICE. The caption strip under a tile always writes the filename; the
 * icon-and-name placeholder, used whenever there is no usable preview, wrote it again inside the
 * tile. Two boxes 62px wide and 19px apart, overlapping by 7px, one wrapping to two lines and the
 * other hiding 70 characters behind an ellipsis - the same string abbreviated two different ways in
 * one 62px column.
 *
 * A RECORDING WAS A DOCUMENT GLYPH. A voice note arrived as an 80px square captioned
 * `vocal_1788949514272.m4a`, so the reader could neither see how long it was nor hear it before
 * sending. It now renders through `VoiceMessagePlayer`, the same component the sent message uses.
 *
 * THE PREDICATE IS THE MIME TYPE AND THE TEST PINS THAT. A `File` named `vocal_*` with an image
 * type must NOT get the player, and an audio file with any other name must. The recorder happens to
 * write `vocal_<timestamp>`; a component keying on that string would be reading prose, and would
 * miss an audio file the reader picked from disk.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ChatComposer from './ChatComposer.svelte';

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

/**
 * happy-dom has no object URLs, and the audio branch is gated on one existing.
 *
 * Stubbed per mount rather than globally: the composer revokes what it creates, and a shared
 * counter would let one test's teardown revoke a URL the next one is still rendering.
 */
function withObjectUrls(): void {
  let n = 0;
  URL.createObjectURL = () => `blob:probe/${(n += 1)}`;
  URL.revokeObjectURL = () => {};
}

function file(name: string, type: string): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type });
}

function mountWith(
  files: File[],
  withSource = false,
  photoHd = false,
  onTogglePhotoHd?: (hd: boolean) => void
): void {
  withObjectUrls();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(ChatComposer, {
    target,
    props: {
      messageText: '',
      onMessageChange: () => {},
      onSend: () => {},
      pendingFiles: files.map((f) => ({ file: f, ...(withSource ? { source: f } : {}) })),
      photoHd,
      onTogglePhotoHd,
      onRemovePendingFile: () => {},
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
}

/** Every element whose whole text is exactly this filename - the count IS the defect. */
function timesNamed(name: string): number {
  return [...document.querySelectorAll('*')].filter(
    (e) => e.children.length === 0 && (e.textContent ?? '').trim() === name
  ).length;
}

function hasPlayer(): boolean {
  return !!document.querySelector('audio');
}

describe('the composer names an attachment once', () => {
  it('writes a plain file name exactly once, where it used to write it twice', () => {
    mountWith([file('rapport-de-stage.docx', 'application/msword')]);

    // One, not two: this is the assertion the previous build fails.
    expect(timesNamed('rapport-de-stage.docx')).toBe(1);
  });

  it('still names a file that has no preview at all', () => {
    mountWith([file('archive.zip', 'application/zip')]);

    expect(timesNamed('archive.zip')).toBe(1);
  });
});

describe('the composer plays a recording rather than naming it', () => {
  it('gives an audio attachment the player and no filename', () => {
    mountWith([file('vocal_1788949514272.m4a', 'audio/mp4')]);

    expect(hasPlayer()).toBe(true);
    // The name is a generated timestamp; showing it tells the reader nothing they can act on.
    expect(timesNamed('vocal_1788949514272.m4a')).toBe(0);
  });

  it('keys on the MIME type, so an audio file the reader picked gets the player too', () => {
    mountWith([file('interview-final.mp3', 'audio/mpeg')]);

    expect(hasPlayer()).toBe(true);
  });

  it('does NOT key on the name, so a `vocal_*` image stays an image', () => {
    // The inverse of the case above, and the one that catches a filename predicate.
    mountWith([file('vocal_1788949514272.png', 'image/png')]);

    expect(hasPlayer()).toBe(false);
  });

  it('keeps the remove control on a recording, which is the only way to take it back', () => {
    mountWith([file('vocal_1788949514272.m4a', 'audio/mp4')]);

    const remove = [...document.querySelectorAll('button')].filter((b) =>
      /retirer|remove/i.test(b.getAttribute('aria-label') ?? '')
    );

    expect(remove.length).toBeGreaterThan(0);
  });

  it('leaves the tray row padding for the cross that overhangs the recording tile', () => {
    mountWith([file('vocal_1788949514272.m4a', 'audio/mp4')]);

    const row = document.querySelector('.overflow-y-auto.flex-wrap');

    expect(row?.classList.contains('pt-2')).toBe(true);
    expect(row?.classList.contains('pr-2')).toBe(true);
  });
});

describe('the HD switch of the staged photos (owner, 2026-11-29)', () => {
  const toggle = () => document.querySelector<HTMLButtonElement>('[data-testid="photo-hd-toggle"]');

  it('is offered only when a staged photo kept its source, and is off by default', () => {
    mountWith([file('a.jpg', 'image/jpeg')], true, false, () => {});

    expect(toggle()).not.toBeNull();
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
  });

  it('is not offered for a photo that cannot grow, nor for a plain file', () => {
    mountWith([file('a.jpg', 'image/jpeg')], false, false, () => {});

    expect(toggle()).toBeNull();
  });

  it('asks for the opposite state when tapped', () => {
    const asked: boolean[] = [];
    mountWith([file('a.jpg', 'image/jpeg')], true, true, (hd) => asked.push(hd));

    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    toggle()?.click();
    expect(asked).toEqual([false]);
  });
});

describe('a pending file without a thumbnail', () => {
  /** The tile holding this name: the cross, the glyph and the name are separate in-flow rows. */
  function tileOf(name: string): HTMLElement {
    const text = [...document.querySelectorAll<HTMLElement>('[title]')].find(
      (e) => e.getAttribute('title') === name && (e.textContent ?? '').trim() === name
    )!;
    return text.closest<HTMLElement>('.group\\/file')!;
  }

  it.each(['clip.mp4', 'a-very-long-name-for-a-video-prepared-on-the-phone-2026-12-17.mp4'])(
    'gives the cross, the glyph and the name each their own row (%s)',
    (name) => {
      mountWith([file(name, 'video/mp4')]);
      const tile = tileOf(name);
      expect(tile).toBeTruthy();
      const rows = [...tile.children].filter((c) => !(c instanceof HTMLImageElement));
      const cross = tile.querySelector('button[aria-label]')!;
      const positioned = (el: Element) => el.className.split(/\s+/).includes('absolute');
      const nameRow = [...tile.querySelectorAll<HTMLElement>('[title]')].find(
        (e) => e.getAttribute('title') === name
      )!;
      // Nothing is positioned on top of another: neither the cross nor the name is absolute.
      expect(positioned(cross)).toBe(false);
      expect(positioned(nameRow)).toBe(false);
      expect(nameRow.className).toContain('truncate');
      // Three rows: the cross, the glyph, the name.
      expect(rows.filter((r) => !r.className.includes('pointer-events-none'))).toHaveLength(3);
      expect(tile.querySelector('svg')).not.toBeNull();
    }
  );

  it('paints the video poster behind them when the entry carries a placeholder', () => {
    withObjectUrls();
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(ChatComposer, {
      target,
      props: {
        messageText: '',
        onMessageChange: () => {},
        onSend: () => {},
        pendingFiles: [{ file: file('clip.mp4', 'video/mp4'), placeholder: 'YTkGJwaRhWUIt4W2' }],
        onRemovePendingFile: () => {},
      },
    });
    mounted.push(() => void unmount(app));
    flushSync();
    expect(tileOf('clip.mp4').querySelector('img[aria-hidden="true"]')).not.toBeNull();
  });
});
