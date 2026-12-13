// @vitest-environment happy-dom
/**
 * PINCH-TO-PEEK on a photo (`pinchPeek`, owner 2026-12-13): two fingers enlarge a COPY in a fixed
 * overlay and it follows them; a lift puts everything back; one finger does nothing at all.
 * Positions come from the events' coordinates, never a clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pinchPeek } from './pinchPeek';

let cleanup: (() => void) | null = null;

beforeEach(() => {
  document.body.innerHTML = `
    <div id="card"><button id="photo" type="button"><img id="img" alt="a" /></button></div>`;
  const img = document.getElementById('img') as HTMLImageElement;
  Object.defineProperty(img, 'currentSrc', { value: 'blob:photo' });
  img.getBoundingClientRect = () =>
    ({ left: 0, top: 100, width: 400, height: 300, right: 400, bottom: 400 }) as DOMRect;
});

afterEach(() => {
  cleanup?.();
  cleanup = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function mount(enabled = true) {
  const node = document.getElementById('photo') as HTMLElement;
  const action = pinchPeek(node, { enabled });
  cleanup = () => action.destroy();
  return { node, img: document.getElementById('img') as HTMLImageElement };
}

const pointer = (node: Element, type: string, id: number, x: number, y: number) =>
  node.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: id,
      pointerType: 'touch',
      clientX: x,
      clientY: y,
    })
  );

const copy = () => document.querySelector<HTMLImageElement>('[data-pinch-peek]');

describe('pinchPeek', () => {
  it('a two-finger pinch enlarges a fixed copy of the photo and a release restores the page', () => {
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    expect(copy()).toBeNull();
    pointer(img, 'pointerdown', 2, 250, 250);

    const peek = copy()!;
    expect(peek).not.toBeNull();
    expect(peek.style.position).toBe('fixed');
    expect(peek.src).toContain('blob:photo');
    expect(img.style.visibility).toBe('hidden');

    pointer(img, 'pointermove', 1, 100, 250);
    pointer(img, 'pointermove', 2, 300, 250);
    expect(peek.style.transform).toContain('scale(2)');
    const scrim = document.querySelector<HTMLElement>('[data-pinch-peek-scrim]')!;
    expect(Number(scrim.style.opacity)).toBeGreaterThan(0);

    pointer(img, 'pointerup', 2, 300, 250);
    expect(copy()).toBeNull();
    expect(document.querySelector('[data-pinch-peek-scrim]')).toBeNull();
    expect(img.style.visibility).toBe('');
  });

  it('the copy follows the midpoint', () => {
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    pointer(img, 'pointermove', 1, 170, 290);
    pointer(img, 'pointermove', 2, 270, 290);
    expect(copy()!.style.transform).toBe('translate(20px, 40px) scale(1)');
  });

  it('a one-finger drag does nothing: no copy, no preventDefault, the photo untouched', () => {
    const { img } = mount();
    const down = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'touch',
      clientX: 10,
      clientY: 10,
    });
    img.dispatchEvent(down);
    pointer(img, 'pointermove', 1, 10, 200);
    const touchmove = new Event('touchmove', { bubbles: true, cancelable: true });
    img.dispatchEvent(touchmove);
    expect(copy()).toBeNull();
    expect(touchmove.defaultPrevented).toBe(false);
    expect(down.defaultPrevented).toBe(false);
    expect(img.style.visibility).toBe('');
    pointer(img, 'pointerup', 1, 10, 200);
    expect(copy()).toBeNull();
  });

  it('refuses the engine pan while two fingers are down, and only then', () => {
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    const during = new Event('touchmove', { bubbles: true, cancelable: true });
    img.dispatchEvent(during);
    expect(during.defaultPrevented).toBe(true);
    pointer(img, 'pointerup', 1, 150, 250);
    const after = new Event('touchmove', { bubbles: true, cancelable: true });
    img.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it('the finger left on the glass after a release does not start a new peek', () => {
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    pointer(img, 'pointerup', 2, 250, 250);
    expect(copy()).toBeNull();
    pointer(img, 'pointermove', 1, 100, 100);
    expect(copy()).toBeNull();
  });

  it('a cancelled pointer ends the peek like a lift', () => {
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    pointer(img, 'pointercancel', 1, 150, 250);
    expect(copy()).toBeNull();
    expect(img.style.visibility).toBe('');
  });

  it('a mouse never peeks', () => {
    const { img } = mount();
    for (const id of [1, 2]) {
      img.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, pointerId: id, pointerType: 'mouse' })
      );
    }
    expect(copy()).toBeNull();
  });

  it('a disabled node is inert and keeps its touch-action', () => {
    const { node, img } = mount(false);
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    expect(copy()).toBeNull();
    expect(node.style.touchAction).toBe('');
  });

  it('an enabled node leaves pinch-zoom out of what the engine may do on it', () => {
    const { node } = mount();
    expect(node.style.touchAction).toBe('pan-y');
  });

  it('swallows the click that ends a peek, once', () => {
    const { node, img } = mount();
    const onClick = vi.fn();
    node.addEventListener('click', onClick);
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    pointer(img, 'pointerup', 2, 250, 250);
    pointer(img, 'pointerup', 1, 150, 250);
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(onClick).not.toHaveBeenCalled();
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('animates back with the motion scale, and removes the copy when it landed', async () => {
    document.documentElement.style.setProperty('--motion-slow', '250ms');
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    pointer(img, 'pointermove', 2, 350, 250);
    const peek = copy()!;
    let land!: () => void;
    const animate = vi.fn(() => ({
      finished: new Promise<void>((resolve) => (land = resolve)),
    }));
    peek.animate = animate as unknown as typeof peek.animate;
    const scrim = document.querySelector<HTMLElement>('[data-pinch-peek-scrim]')!;
    scrim.animate = vi.fn() as unknown as typeof scrim.animate;

    pointer(img, 'pointerup', 2, 350, 250);
    expect(animate).toHaveBeenCalledOnce();
    const [keyframes, options] = animate.mock.calls[0] as unknown as [
      Keyframe[],
      KeyframeAnimationOptions,
    ];
    expect(options.duration).toBe(250);
    expect(keyframes[1].transform).toContain('scale(1)');
    expect(copy()).not.toBeNull();
    land();
    await Promise.resolve();
    await Promise.resolve();
    expect(copy()).toBeNull();
    expect(img.style.visibility).toBe('');
    document.documentElement.style.removeProperty('--motion-slow');
  });

  it('under prefers-reduced-motion the copy goes at once, with no animation', () => {
    document.documentElement.style.setProperty('--motion-slow', '250ms');
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    const peek = copy()!;
    const animate = vi.fn();
    peek.animate = animate as unknown as typeof peek.animate;
    pointer(img, 'pointerup', 1, 150, 250);
    expect(animate).not.toHaveBeenCalled();
    expect(copy()).toBeNull();
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty('--motion-slow');
  });

  it('removes the copy and restores the photo when it leaves the page mid-peek', () => {
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    cleanup!();
    cleanup = null;
    expect(copy()).toBeNull();
    expect(img.style.visibility).toBe('');
  });
});
