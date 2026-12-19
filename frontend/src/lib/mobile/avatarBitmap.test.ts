// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderedAvatarPng } from './avatarBitmap';

/** A 2d context that records what was painted - happy-dom has none of its own. */
function recordingContext() {
  const calls: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key === 'createLinearGradient') {
        return (...args: number[]) => {
          calls.push(`createLinearGradient(${args.join(',')})`);
          return { addColorStop: (at: number, c: string) => calls.push(`stop${at}=${c}`) };
        };
      }
      return (...args: unknown[]) => {
        calls.push(`${key}(${args.filter((a) => typeof a === 'string').join(',')})`);
      };
    },
    set(target, key: string, value) {
      if (key === 'fillStyle' && typeof value === 'object') {
        calls.push('fillStyle=gradient');
        target[key] = value;
        return true;
      }
      target[key] = value;
      if (key === 'fillStyle') calls.push(`fillStyle=${value}`);
      return true;
    },
  });
  return { ctx, calls };
}

describe('renderedAvatarPng', () => {
  let calls: string[];
  beforeEach(() => {
    const recording = recordingContext();
    calls = recording.calls;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      recording.ctx as unknown as CanvasRenderingContext2D
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,x');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  function photo(src: string) {
    const img = document.createElement('img');
    img.src = src;
    Object.defineProperty(img, 'complete', { value: true });
    Object.defineProperty(img, 'naturalWidth', { value: 80 });
    Object.defineProperty(img, 'naturalHeight', { value: 60 });
    return img;
  }

  it('paints a loaded photo, cropped square', async () => {
    const root = document.createElement('span');
    root.appendChild(photo('blob:tauri://localhost/abc'));
    expect(await renderedAvatarPng(root)).toBe('data:image/png;base64,x');
    expect(calls.filter((c) => c.startsWith('drawImage'))).toHaveLength(1);
  });

  it('reads a photo served from another origin through fetch, never the tainting <img>', async () => {
    // A named group's picture on the native apps: the `<img>` holds the API URL itself.
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 80, height: 60 }));
    const get = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['x']) });
    vi.stubGlobal('fetch', get);
    const root = document.createElement('span');
    root.appendChild(photo('https://canari.emse.fr/api/media/public/g1.webp'));
    expect(await renderedAvatarPng(root)).toBe('data:image/png;base64,x');
    expect(get).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.startsWith('drawImage'))).toHaveLength(1);
    // The same pill redrawn asks nothing again.
    await renderedAvatarPng(root);
    expect(get).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('draws nothing, and says so, when the foreign photo cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('refused')));
    const root = document.createElement('span');
    root.appendChild(photo('https://canari.emse.fr/api/media/public/g2.webp'));
    expect(await renderedAvatarPng(root)).toBeNull();
    expect(calls.some((c) => c.startsWith('drawImage'))).toBe(false);
    vi.unstubAllGlobals();
  });

  it('paints the initials on their own background when there is no photo', async () => {
    const root = document.createElement('span');
    const initials = document.createElement('div');
    initials.textContent = 'AB';
    initials.style.backgroundColor = 'rgb(5, 5, 5)';
    initials.style.color = 'rgb(255, 204, 0)';
    root.appendChild(initials);
    document.body.appendChild(root);
    await renderedAvatarPng(root);
    expect(calls).toContain('fillStyle=rgb(5, 5, 5)');
    expect(calls).toContain('fillText(AB)');
  });

  it('paints the disc of the avatar when the initials sit in a transparent span inside it', async () => {
    // `Avatar`: the disc on a div, the initials in a `text-zoom-exempt` span with no background.
    const root = document.createElement('span');
    const disc = document.createElement('div');
    disc.style.backgroundColor = 'rgb(16, 24, 48)';
    disc.style.color = 'rgb(255, 204, 0)';
    const initials = document.createElement('span');
    initials.textContent = 'CT';
    disc.appendChild(initials);
    root.appendChild(disc);
    document.body.appendChild(root);
    await renderedAvatarPng(root);
    expect(calls).toContain('fillStyle=rgb(16, 24, 48)');
    expect(calls).toContain('fillText(CT)');
  });

  it('paints a placeholder as the CSS gradient, stops read from the resolved tokens', async () => {
    const root = document.createElement('span');
    const disc = document.createElement('div');
    disc.className = 'avatar-placeholder';
    disc.dataset.hue = '3';
    disc.style.setProperty('--avatar-hue-from', ' #3b82f6');
    disc.style.setProperty('--avatar-hue-to', '#1d4ed8 ');
    disc.style.color = 'rgb(255, 255, 255)';
    const initials = document.createElement('span');
    initials.textContent = 'GR';
    disc.appendChild(initials);
    root.appendChild(disc);
    document.body.appendChild(root);
    await renderedAvatarPng(root);
    expect(calls).toContain('createLinearGradient(0,0,96,96)');
    expect(calls).toContain('stop0=#3b82f6');
    expect(calls).toContain('stop1=#1d4ed8');
    expect(calls).toContain('fillStyle=gradient');
    expect(calls).toContain('fillText(GR)');
  });

  it('paints the gradient under a glyph placeholder too (a group with no name)', async () => {
    const root = document.createElement('span');
    root.className = 'avatar-placeholder';
    root.style.setProperty('--avatar-hue-from', '#16a34a');
    root.style.setProperty('--avatar-hue-to', '#15803d');
    root.innerHTML = '<svg width="16" height="16"></svg>';
    document.body.appendChild(root);
    vi.stubGlobal(
      'Image',
      class {
        src = '';
        decode() {
          return Promise.resolve();
        }
      }
    );
    await renderedAvatarPng(root);
    vi.unstubAllGlobals();
    expect(calls).toContain('stop0=#16a34a');
    expect(calls.some((c) => c.startsWith('drawImage'))).toBe(true);
  });

  it('draws every face of an unnamed group, not the first only', async () => {
    const root = document.createElement('span');
    root.setAttribute('data-unnamed-group-faces', '');
    for (const id of ['u1', 'u2']) {
      const face = document.createElement('span');
      face.setAttribute('data-unnamed-group-face', id);
      face.appendChild(photo(`blob:tauri://localhost/${id}`));
      root.appendChild(face);
    }
    expect(await renderedAvatarPng(root)).toBe('data:image/png;base64,x');
    // One photo per face (the old path painted the whole node once, so the second face was lost),
    // and a transparent gap cut around the second face like the web's ring: two clips plus the gap.
    expect(calls.filter((c) => c.startsWith('drawImage'))).toHaveLength(2);
    expect(calls.filter((c) => c.startsWith('arc'))).toHaveLength(3);
  });

  it('draws the one face an unnamed group has so far, with no gap', async () => {
    const root = document.createElement('span');
    const face = document.createElement('span');
    face.setAttribute('data-unnamed-group-face', 'u1');
    face.appendChild(photo('blob:tauri://localhost/u1'));
    root.appendChild(face);
    await renderedAvatarPng(root);
    expect(calls.filter((c) => c.startsWith('drawImage'))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('arc'))).toHaveLength(1);
  });

  it('adds the presence dot when the web shows one', async () => {
    const root = document.createElement('span');
    const initials = document.createElement('div');
    initials.textContent = 'AB';
    const dot = document.createElement('span');
    dot.setAttribute('data-presence-dot', '');
    dot.style.backgroundColor = 'rgb(34, 197, 94)';
    root.append(initials, dot);
    document.body.appendChild(root);
    await renderedAvatarPng(root);
    expect(calls).toContain('fillStyle=rgb(34, 197, 94)');
  });
});
