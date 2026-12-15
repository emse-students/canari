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
      // The first finger of a gesture is the primary pointer, as on a device.
      isPrimary: id === 1,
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
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(onClick).not.toHaveBeenCalled();
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('a mouse click or a keyboard activation after a touch peek is not swallowed', () => {
    const { node, img } = mount();
    const onClick = vi.fn();
    node.addEventListener('click', onClick);
    const peekThenLift = () => {
      pointer(img, 'pointerdown', 1, 150, 250);
      pointer(img, 'pointerdown', 2, 250, 250);
      pointer(img, 'pointerup', 2, 250, 250);
      pointer(img, 'pointerup', 1, 150, 250);
    };
    // A mouse press begins a new interaction: its click is a click.
    peekThenLift();
    img.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', pointerId: 9 })
    );
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(onClick).toHaveBeenCalledTimes(1);
    // Enter on the focused button has no pointer behind it (detail 0).
    peekThenLift();
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    expect(onClick).toHaveBeenCalledTimes(2);
    // ...and the guard is gone with it: the next real click is not eaten either.
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(onClick).toHaveBeenCalledTimes(3);
  });

  it('binds its window listeners only while the click guard is armed', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { img } = mount();
    expect(add).not.toHaveBeenCalledWith('click', expect.anything(), expect.anything());
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    expect(add).not.toHaveBeenCalledWith('click', expect.anything(), expect.anything());
    pointer(img, 'pointerup', 2, 250, 250);
    expect(add).toHaveBeenCalledWith('click', expect.anything(), { capture: true });
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(remove).toHaveBeenCalledWith('click', expect.anything(), { capture: true });
  });

  it('a lost pointerup leaves no stale finger: a later single touch never peeks', () => {
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    // The pointerup of finger 1 never arrives. A new gesture starts with a NEW primary pointer.
    img.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 5,
        pointerType: 'touch',
        isPrimary: true,
        clientX: 200,
        clientY: 250,
      })
    );
    expect(copy()).toBeNull();
    // And two real fingers after that still peek.
    pointer(img, 'pointerdown', 6, 260, 250);
    expect(copy()).not.toBeNull();
  });

  it('a lost pointerup during a peek does not wedge the next gesture', () => {
    const { img } = mount();
    pointer(img, 'pointerdown', 1, 150, 250);
    pointer(img, 'pointerdown', 2, 250, 250);
    expect(copy()).not.toBeNull();
    // Nothing lifts. The next gesture's first finger is primary again.
    pointer(img, 'pointerdown', 1, 150, 250);
    expect(copy()).toBeNull();
    pointer(img, 'pointerdown', 2, 250, 250);
    expect(copy()).not.toBeNull();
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

describe('pinchPeek on a video (CanaReels, owner 2026-12-15)', () => {
  let frames: Array<() => void> = [];
  let video: HTMLVideoElement;

  beforeEach(() => {
    frames = [];
    document.body.innerHTML = `<div id="wrap"><video id="clip"></video></div>`;
    video = document.getElementById('clip') as HTMLVideoElement;
    Object.defineProperty(video, 'videoWidth', { value: 720, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: 1280, configurable: true });
    Object.defineProperty(video, 'readyState', { value: 4, configurable: true });
    video.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 360, height: 640, right: 360, bottom: 640 }) as DOMRect;
    video.requestVideoFrameCallback = ((cb: () => void) => frames.push(cb)) as never;
    video.cancelVideoFrameCallback = vi.fn() as never;
    video.pause = vi.fn();
  });

  function mountVideo() {
    const node = document.getElementById('wrap') as HTMLElement;
    const action = pinchPeek(node, { enabled: true });
    cleanup = () => action.destroy();
    return node;
  }

  it('enlarges a canvas copy, hides the clip without pausing it, and restores it on release', () => {
    const node = mountVideo();
    pointer(video, 'pointerdown', 1, 100, 300);
    pointer(video, 'pointerdown', 2, 200, 300);
    const peek = document.querySelector<HTMLCanvasElement>('canvas[data-pinch-peek]')!;
    expect(peek).not.toBeNull();
    expect(peek.width).toBe(720);
    expect(peek.style.position).toBe('fixed');
    expect(video.style.visibility).toBe('hidden');
    expect(video.pause).not.toHaveBeenCalled();
    // The copy keeps drawing the playing clip: a frame is asked for again after each draw.
    expect(frames.length).toBe(1);
    frames.shift()!();
    expect(frames.length).toBe(1);

    pointer(video, 'pointerup', 1, 100, 300);
    expect(document.querySelector('[data-pinch-peek]')).toBeNull();
    expect(video.style.visibility).toBe('');
    expect(video.cancelVideoFrameCallback).toHaveBeenCalled();
    expect(video.pause).not.toHaveBeenCalled();
    expect(node.style.touchAction).toBe('pan-y');
  });

  it('does not peek a clip with no decoded frame yet', () => {
    Object.defineProperty(video, 'videoWidth', { value: 0, configurable: true });
    mountVideo();
    pointer(video, 'pointerdown', 1, 100, 300);
    pointer(video, 'pointerdown', 2, 200, 300);
    expect(document.querySelector('[data-pinch-peek]')).toBeNull();
    expect(video.style.visibility).toBe('');
  });

  it('stops redrawing when the clip leaves the page mid-peek', () => {
    mountVideo();
    pointer(video, 'pointerdown', 1, 100, 300);
    pointer(video, 'pointerdown', 2, 200, 300);
    cleanup!();
    cleanup = null;
    expect(document.querySelector('[data-pinch-peek]')).toBeNull();
    expect(video.cancelVideoFrameCallback).toHaveBeenCalled();
  });
});
