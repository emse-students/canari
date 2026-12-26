import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECK_MS,
  STALL_MS,
  boardPaintFault,
  startPaintWatch,
  type BoardFacts,
  type PaintWatchDeps,
} from './paintWatch';

const sound: BoardFacts = {
  connected: true,
  layerWidth: 500,
  layerHeight: 900,
  scale: 1,
  panX: 10,
  panY: 20,
  gridChildren: 576,
  cells: 576,
};

describe('boardPaintFault', () => {
  it('is null for a sound board', () => expect(boardPaintFault(sound)).toBeNull());
  it('names a detached board', () =>
    expect(boardPaintFault({ ...sound, connected: false })).toMatch(/detached/));
  it('names a view that is not a number', () => {
    expect(boardPaintFault({ ...sound, scale: NaN })).toMatch(/not a number/);
    expect(boardPaintFault({ ...sound, panX: Infinity })).toMatch(/not a number/);
    expect(boardPaintFault({ ...sound, scale: 0 })).toMatch(/not a number/);
  });
  it('names a layer with no size', () =>
    expect(boardPaintFault({ ...sound, layerWidth: 0 })).toMatch(/no size/));
  it('names a grid that lost cells', () =>
    expect(boardPaintFault({ ...sound, gridChildren: 3 })).toMatch(/3 elements for 576/));
});

describe('startPaintWatch', () => {
  let clock = 0;
  let visible = true;
  let frames: Array<() => void> = [];
  let tick: () => void = () => {};
  let facts: BoardFacts | null = sound;
  const deps: PaintWatchDeps = {
    now: () => clock,
    visible: () => visible,
    requestFrame: (cb) => frames.push(cb),
    setTimer: (cb) => {
      tick = cb;
      return 1 as unknown as ReturnType<typeof setInterval>;
    },
    clearTimer: () => {},
  };
  const advance = () => {
    clock += CHECK_MS;
    tick();
  };
  const runFrames = () => {
    const due = frames;
    frames = [];
    due.forEach((cb) => cb());
  };

  beforeEach(() => {
    clock = 0;
    visible = true;
    frames = [];
    facts = sound;
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('stays silent while frames run and the board is sound', () => {
    startPaintWatch(
      () => facts,
      () => ({}),
      deps
    );
    for (let i = 0; i < 10; i++) {
      advance();
      runFrames();
    }
    expect(console.error).not.toHaveBeenCalled();
  });

  it('accuses a screen that stops repainting while visible, once, and notes the recovery', () => {
    startPaintWatch(
      () => facts,
      () => ({ moves: 7 }),
      deps
    );
    advance();
    for (let i = 0; i < STALL_MS / CHECK_MS + 3; i++) advance();
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.error).mock.calls[0][1]).toMatchObject({ moves: 7 });
    runFrames();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('does not accuse a hidden page, which gets no frames by design', () => {
    startPaintWatch(
      () => facts,
      () => ({}),
      deps
    );
    advance();
    visible = false;
    for (let i = 0; i < 10; i++) advance();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('reports a board fault once per distinct fault', () => {
    startPaintWatch(
      () => facts,
      () => ({}),
      deps
    );
    facts = { ...sound, layerHeight: 0 };
    advance();
    runFrames();
    advance();
    runFrames();
    expect(console.error).toHaveBeenCalledTimes(1);
    facts = { ...sound, scale: NaN };
    advance();
    expect(console.error).toHaveBeenCalledTimes(2);
  });
});
