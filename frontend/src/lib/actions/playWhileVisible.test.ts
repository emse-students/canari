// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isExpectedPlayInterruption,
  playWhileVisible,
  isStandingAutoplayRefusal,
  noteStandingAutoplayRefusal,
  resetStandingAutoplayRefusalsForTest,
} from './playWhileVisible';

describe('isExpectedPlayInterruption', () => {
  const base = { stillVisible: true, paused: false, sourceChanged: false };

  it('an AbortError after the video left the screen is the feed own decision', () => {
    expect(isExpectedPlayInterruption('AbortError', { ...base, stillVisible: false })).toBe(true);
  });

  it('an AbortError on a paused or re-sourced element is explained', () => {
    expect(isExpectedPlayInterruption('AbortError', { ...base, paused: true })).toBe(true);
    expect(isExpectedPlayInterruption('AbortError', { ...base, sourceChanged: true })).toBe(true);
  });

  it('an AbortError of a play a newer play replaced is explained (background then back)', () => {
    expect(isExpectedPlayInterruption('AbortError', { ...base, superseded: true })).toBe(true);
    expect(isExpectedPlayInterruption('AbortError', { ...base, superseded: false })).toBe(false);
  });

  it('an AbortError with no explaining fact stays a warning', () => {
    expect(isExpectedPlayInterruption('AbortError', base)).toBe(false);
  });

  it('a refusal is never an expected interruption', () => {
    expect(isExpectedPlayInterruption('NotAllowedError', { ...base, stillVisible: false })).toBe(
      false
    );
  });
});

describe('a play() aborted by scrolling past', () => {
  let callback: IntersectionObserverCallback;
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

  beforeEach(() => {
    warn.mockClear();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: IntersectionObserverCallback) {
          callback = cb;
        }
        observe() {}
        disconnect() {}
      }
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  function enter(video: HTMLVideoElement, isIntersecting: boolean) {
    callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
    return video;
  }

  it('logs no warning when the video leaves while its play is pending', async () => {
    const video = document.createElement('video');
    let reject!: (e: unknown) => void;
    vi.spyOn(video, 'play').mockImplementation(
      () => new Promise<void>((_, r) => (reject = r)) as Promise<void>
    );
    const action = playWhileVisible(video);
    enter(video, true);
    enter(video, false);
    reject(new DOMException('interrupted', 'AbortError'));
    await Promise.resolve();
    await Promise.resolve();
    expect(warn).not.toHaveBeenCalled();
    (action as { destroy?: () => void }).destroy?.();
  });

  it('an older play aborted after a newer one started leaves the newer one an ambient start', async () => {
    const { Log } = await import('$lib/utils/Log');
    const said = vi.spyOn(Log, 'd');
    const video = document.createElement('video');
    const rejects: ((e: unknown) => void)[] = [];
    vi.spyOn(video, 'play').mockImplementation(
      () => new Promise<void>((_, r) => rejects.push(r)) as Promise<void>
    );
    const action = playWhileVisible(video);
    enter(video, true); // play #1
    enter(video, false); // a pause aborts it, as the background does
    enter(video, true); // play #2 before #1's rejection lands
    rejects[0](new DOMException('interrupted', 'AbortError'));
    await Promise.resolve();
    await Promise.resolve();
    // #2's own 'play' event must still read as the feed's start, never as the reader's.
    video.dispatchEvent(new Event('play'));
    said.mockClear();
    enter(video, true); // a further intersection: would log "reader started" if the marker was lost
    expect(said.mock.calls.map(([, line]) => String(line)).join('|')).not.toContain(
      'resuming a video the reader started'
    );
    (action as { destroy?: () => void }).destroy?.();
  });

  it('Jamais leaves a video come into view on its first frame; Toujours (the default) plays it', async () => {
    const { settings } = await import('$lib/stores/settingsStore.svelte');
    settings.setVideoAutoplay('never');
    const still = document.createElement('video');
    const stillPlay = vi.spyOn(still, 'play').mockResolvedValue(undefined);
    const stillAction = playWhileVisible(still);
    enter(still, true);
    expect(stillPlay).not.toHaveBeenCalled();
    (stillAction as { destroy?: () => void }).destroy?.();

    settings.setVideoAutoplay('always');
    const playing = document.createElement('video');
    const play = vi.spyOn(playing, 'play').mockResolvedValue(undefined);
    const action = playWhileVisible(playing);
    enter(playing, true);
    expect(play).toHaveBeenCalledTimes(1);
    (action as { destroy?: () => void }).destroy?.();
    settings.setVideoAutoplay('');
  });

  it('Jamais: a video the READER started plays again when a viewer over it closes (review of #3329)', async () => {
    const { settings } = await import('$lib/stores/settingsStore.svelte');
    const { holdPlayback } = await import('./playWhileVisible');
    settings.setVideoAutoplay('never');
    const video = document.createElement('video');
    let paused = true;
    Object.defineProperty(video, 'paused', { get: () => paused });
    const play = vi.spyOn(video, 'play').mockImplementation(async () => {
      paused = false;
      video.dispatchEvent(new Event('play'));
    });
    vi.spyOn(video, 'pause').mockImplementation(() => {
      paused = true;
      video.dispatchEvent(new Event('pause'));
    });
    const action = playWhileVisible(video);
    enter(video, true);
    expect(play).not.toHaveBeenCalled();
    // The reader's tap on the play button.
    await video.play();
    const release = holdPlayback('a viewer opens');
    expect(paused).toBe(true);
    release();
    expect(play).toHaveBeenCalledTimes(2);
    expect(paused).toBe(false);
    (action as { destroy?: () => void }).destroy?.();
    settings.setVideoAutoplay('');
  });

  it('still warns on a refusal', async () => {
    const video = document.createElement('video');
    vi.spyOn(video, 'play').mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    const action = playWhileVisible(video);
    enter(video, true);
    await Promise.resolve();
    await Promise.resolve();
    expect(warn).toHaveBeenCalledTimes(1);
    (action as { destroy?: () => void }).destroy?.();
  });
});

describe('the engine standing autoplay refusal', () => {
  it('is a MUTED NotAllowedError, and only that', () => {
    expect(isStandingAutoplayRefusal('NotAllowedError', true)).toBe(true);
    expect(isStandingAutoplayRefusal('NotAllowedError', false)).toBe(false);
    expect(isStandingAutoplayRefusal('NotSupportedError', true)).toBe(false);
    expect(isStandingAutoplayRefusal('AbortError', true)).toBe(false);
  });

  it('is said for the first of the session and counted for the rest', () => {
    resetStandingAutoplayRefusalsForTest();
    expect(noteStandingAutoplayRefusal()).toBe(true);
    expect(noteStandingAutoplayRefusal()).toBe(false);
    expect(noteStandingAutoplayRefusal()).toBe(false);
  });
});
