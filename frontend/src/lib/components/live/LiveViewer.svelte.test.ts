// @vitest-environment happy-dom
/**
 * The live viewer's screens, mounted: connecting, playing with the LIVE badge and the time on air,
 * "live complet" with a retry that plays, the end, the neutral "indisponible", a reconnect that never
 * says "complet", the sound toggle, Escape and the X closing it, and the seat given back on close.
 * The player's outside world is faked (`deps`): no network, no MSE, no timer runs by itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import LiveViewer from './LiveViewer.svelte';
import { LiveRefusalError } from '$lib/live/api';
import type {
  LiveMediaSourceLike,
  LivePlayerDeps,
  LiveSourceBufferLike,
} from '$lib/live/livePlayer';
import type { LiveChatDeps } from '$lib/live/liveChat';
import type { LiveLimits, LiveListItem, LiveManifest } from '$lib/live/types';
import { VIDEO_SOUND_KEY, videoSound } from '$lib/stores/videoSound.svelte';
import { setContentModerator } from '$lib/stores/userState.svelte';
import { m } from '$lib/paraglide/messages';
import { resetScreenOrientationForTest } from '$lib/mobile/screenOrientation.svelte';

vi.mock('$lib/utils/appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appVersion')>()),
  isAndroidTauriRuntime: () => true,
  isIosTauriRuntime: () => false,
}));
vi.mock('$lib/components/shared/Avatar.svelte', async () => ({
  default: (await import('../reels/AvatarStub.test-helper.svelte')).default,
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: () => '',
  resolveUserDisplayName: async () => 'Ada',
}));
vi.mock('$lib/associations/api', () => ({
  getAssociationFromCatalogue: vi.fn(),
  ensureContentModerator: vi.fn(async () => false),
}));
vi.mock('$lib/stores/userState.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/userState.svelte')>()),
  currentUserId: () => 'a'.repeat(64),
}));
const ending = vi.hoisted(() => ({
  endLive: vi.fn(async () => ({})),
  showConfirm: vi.fn(async () => true),
  showToast: vi.fn(),
}));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: ending.showToast }));
vi.mock('$lib/live/api', async (orig) => ({
  ...(await orig<typeof import('$lib/live/api')>()),
  endLive: ending.endLive,
}));
vi.mock('$lib/stores/confirm.svelte', () => ({ showConfirm: ending.showConfirm }));
vi.mock('$lib/utils/historyOverlayStack', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/historyOverlayStack')>()),
  pushHistoryOverlay: vi.fn(),
  closeHistoryOverlayFromUi: vi.fn((close: () => void) => close()),
}));

const LIMITS = { chatMessageMaxChars: 300, reactionTapsPerWindow: 10 } as LiveLimits;

const LIVE: LiveListItem = {
  id: '0b6f3a2e-9c1d-4e5f-8a7b-1c2d3e4f5a6b',
  broadcasterId: 'u1',
  associationId: null,
  startedAt: '2026-10-19T10:00:00.000Z',
};

function box(type: string, payload = 0): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(8 + payload);
  new DataView(b.buffer).setUint32(0, 8 + payload);
  for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
  return b;
}

class FakeBuffer extends EventTarget implements LiveSourceBufferLike {
  updating = false;
  mode = '';
  end = 0;
  get buffered() {
    const end = this.end;
    return { length: end > 0 ? 1 : 0, start: () => 0, end: () => end };
  }
  appendBuffer(data: Uint8Array<ArrayBuffer>) {
    if (String.fromCharCode(...data.subarray(4, 8)) !== 'moov') this.end += 2;
    queueMicrotask(() => this.dispatchEvent(new Event('updateend')));
  }
  remove() {
    queueMicrotask(() => this.dispatchEvent(new Event('updateend')));
  }
}
class FakeSource extends EventTarget implements LiveMediaSourceLike {
  readyState = 'open';
  addSourceBuffer() {
    return new FakeBuffer();
  }
}

const refusal = (kind: LiveRefusalError['kind'], status: number, viewerCap: number | null = null) =>
  new LiveRefusalError(status, null, kind, kind, viewerCap, null, null);

let timers: (() => void)[];
let liveErrors: unknown[];
let manifestErrors: unknown[];
/** What the next manifest answers as its viewer count. */
let viewerCount: number | null;
let deps: Partial<LivePlayerDeps>;
let chatDeps: Partial<LiveChatDeps>;
const mounted: Record<string, unknown>[] = [];

beforeEach(() => {
  timers = [];
  liveErrors = [];
  manifestErrors = [];
  viewerCount = 1;
  // A hand mute, whatever the module held before (setMuted is a no-op when already muted).
  videoSound.setMuted(false);
  videoSound.setMuted(true);
  chatDeps = {
    postMessage: vi.fn(),
    postReactions: vi.fn(async (_l: string, burstId: string) => ({ burstId, seq: 1 })),
    hideMessage: vi.fn(),
    seal: vi.fn(async (_k, _l, _c, _a, text: string) => `S:${text}`),
    open: vi.fn(async (_k, _l, _c, _a, sealed: string) => sealed.slice(2)),
    newId: () => '00000000-0000-4000-8000-000000000001',
  };
  // happy-dom's media element does not play; the player only needs play() to answer.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  deps = {
    fetchLive: vi.fn(async () => {
      const e = liveErrors.shift();
      if (e) throw e;
      return { ...LIVE, lastSegmentAt: null, nextIndex: 2, key: 'ab'.repeat(32) };
    }),
    fetchManifest: vi.fn(async () => {
      const e = manifestErrors.shift();
      if (e) throw e;
      return {
        liveId: LIVE.id,
        nextIndex: 2,
        lastSegmentAt: '2026-10-19T10:01:05.000Z',
        serverNow: '2026-10-19T10:01:05.000Z',
        segments: [
          { index: 0, name: 'a', bytes: 1 },
          { index: 1, name: 'b', bytes: 1 },
        ],
        viewers: viewerCount,
      };
    }),
    fetchSegment: vi.fn(async (_id: string, name: string) => new TextEncoder().encode(name).buffer),
    // A self-contained segment, as the broadcaster uploads it: the init, then one fragment.
    openSegment: vi.fn(async () => {
      const segment = new Uint8Array(56);
      segment.set(box('ftyp', 4));
      segment.set(box('moov', 12), 12);
      // The moov's content is one framable box: the player reads its tracks (none here).
      segment.set(box('free', 4), 20);
      segment.set(box('moof', 0), 32);
      segment.set(box('mdat', 8), 40);
      return segment;
    }),
    leaveSeat: vi.fn(async () => {}),
    mediaSource: () => ({
      name: 'MediaSource',
      create: () => new FakeSource(),
      isTypeSupported: () => true,
    }),
    attach: () => () => {},
    schedule: (fn) => {
      timers.push(fn);
      return () => {
        const i = timers.indexOf(fn);
        if (i >= 0) timers.splice(i, 1);
      };
    },
  };
});

afterEach(() => {
  setContentModerator(false);
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function settle() {
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 10; j++) await Promise.resolve();
    await tick();
  }
  flushSync();
}

async function render(live: LiveListItem = LIVE) {
  const onClose = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(LiveViewer, {
      target,
      props: {
        live,
        onClose,
        deps,
        chatDeps,
        fetchLimits: async () => LIMITS,
      },
    })
  );
  await settle();
  return { onClose };
}

const viewer = () => document.querySelector<HTMLElement>('[data-live-viewer]')!;
const stateOf = () => viewer().getAttribute('data-live-state');

describe('LiveViewer', () => {
  it('plays with the LIVE badge, the time on air, and a named dialog', async () => {
    await render();
    expect(stateOf()).toBe('playing');
    expect(viewer().getAttribute('role')).toBe('dialog');
    expect(viewer().getAttribute('aria-label')).toBe(m.live_viewer_label({ name: 'Ada' }));
    expect(document.querySelector('[data-live-badge]')).not.toBeNull();
    expect(document.querySelector('[data-live-elapsed]')?.textContent?.trim()).toBe('1:05');
    expect(document.activeElement).toBe(document.querySelector('[data-live-close]'));
  });

  it('shows HOW MANY watch - an eye and the number, the plural for a screen reader - and follows each poll', async () => {
    await render();
    const count = () => document.querySelector<HTMLElement>('[data-live-viewer-count]');
    expect(count()?.getAttribute('data-live-viewer-count')).toBe('1');
    expect(count()?.querySelector('svg')).not.toBeNull();
    expect(count()?.textContent).toContain(m.live_viewer_count({ count: 1 }));
    expect(count()?.getAttribute('aria-live')).toBe('off');
    viewerCount = 7;
    timers.shift()!();
    await settle();
    expect(count()?.getAttribute('data-live-viewer-count')).toBe('7');
    expect(count()?.textContent).toContain(m.live_viewer_count({ count: 7 }));
    // No count to show: nothing drawn, never a stale or guessed number.
    viewerCount = null;
    timers.shift()!();
    await settle();
    expect(count()).toBeNull();
  });

  it('a failed poll (reconnecting) takes the count off the screen, and the next answer brings it back', async () => {
    await render();
    expect(document.querySelector('[data-live-viewer-count]')).not.toBeNull();
    manifestErrors.push(refusal('seats-unavailable', 503));
    timers.shift()!();
    await settle();
    expect(stateOf()).toBe('reconnecting');
    expect(document.querySelector('[data-live-viewer-count]')).toBeNull();
    viewerCount = 3;
    timers.shift()!();
    await settle();
    expect(
      document.querySelector('[data-live-viewer-count]')?.getAttribute('data-live-viewer-count')
    ).toBe('3');
  });

  it('draws no count on the end screen', async () => {
    await render();
    expect(document.querySelector('[data-live-viewer-count]')).not.toBeNull();
    manifestErrors.push(refusal('ended', 410));
    timers.shift()!();
    await settle();
    expect(document.querySelector('[data-live-viewer-count]')).toBeNull();
  });

  it('"live complet" offers a retry that plays, and never takes the reconnect line', async () => {
    liveErrors.push(refusal('full', 503, 24));
    await render();
    expect(stateOf()).toBe('full');
    expect(viewer().textContent).toContain(m.live_viewer_full_title());
    expect(timers).toHaveLength(0);
    document.querySelector<HTMLButtonElement>('[data-live-retry]')!.click();
    await settle();
    expect(stateOf()).toBe('playing');
  });

  it('seats-unavailable is a reconnect, never "complet"', async () => {
    liveErrors.push(refusal('seats-unavailable', 503));
    await render();
    expect(stateOf()).toBe('reconnecting');
    expect(viewer().textContent).toContain(m.live_viewer_reconnecting());
    expect(viewer().textContent).not.toContain(m.live_viewer_full_title());
    timers.shift()!();
    await settle();
    expect(stateOf()).toBe('playing');
  });

  it('the end says so and offers the way back', async () => {
    await render();
    manifestErrors.push(refusal('ended', 410));
    timers.shift()!();
    await settle();
    expect(stateOf()).toBe('ended');
    expect(viewer().textContent).toContain(m.live_viewer_ended_title());
    expect(document.querySelector('[data-live-back]')).not.toBeNull();
  });

  it('the LIVE pill leaves once the end is known', async () => {
    await render();
    expect(document.querySelector('[data-live-badge]')).not.toBeNull();
    manifestErrors.push(refusal('ended', 410));
    timers.shift()!();
    await settle();
    expect(stateOf()).toBe('ended');
    expect(document.querySelector('[data-live-badge]')).toBeNull();
  });

  it('a cut live gets its own screen, with the way back, and not the plain end', async () => {
    await render();
    manifestErrors.push(
      new LiveRefusalError(410, 'LIVE_ENDED', '', 'ended', null, null, null, 'cut')
    );
    timers.shift()!();
    await settle();
    expect(stateOf()).toBe('ended');
    expect(viewer().textContent).toContain(m.live_viewer_cut_title());
    expect(viewer().textContent).not.toContain(m.live_viewer_ended_title());
    expect(document.querySelector('[data-live-back]')).not.toBeNull();
  });

  it.each([
    ['not-found', 404],
    ['removed', 403],
    ['disabled', 404],
  ] as const)('%s is the neutral "indisponible" screen', async (kind, status) => {
    liveErrors.push(refusal(kind, status));
    const { onClose } = await render();
    expect(stateOf()).toBe('unavailable');
    expect(viewer().textContent).toContain(m.live_viewer_unavailable_title());
    document.querySelector<HTMLButtonElement>('[data-live-back]')!.click();
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the top bar from overlapping: the name column has a floor, the actions are one group that wraps whole', async () => {
    await render();
    const identity = document.querySelector<HTMLElement>('[data-live-top-identity]')!;
    const actions = document.querySelector<HTMLElement>('[data-live-top-actions]')!;
    const bar = identity.parentElement!;
    expect(actions.parentElement).toBe(bar);
    expect(bar.classList.contains('flex-wrap')).toBe(true);
    expect(identity.classList.contains('min-w-40')).toBe(true);
    expect(actions.classList.contains('shrink-0')).toBe(true);
    for (const sel of ['report', 'sound', 'chat-toggle', 'share', 'close']) {
      expect(actions.querySelector(`[data-live-${sel}]`), sel).not.toBeNull();
    }
    expect(identity.contains(document.querySelector('[data-live-report]'))).toBe(false);
  });

  it("a holder of the live's association gets the end, asks first, and ends it; a viewer gets none (decision 7)", async () => {
    await render();
    expect(document.querySelector('[data-live-end-for-association]')).toBeNull();
    for (const t of mounted.splice(0)) unmount(t);
    await render({ ...LIVE, viewerSpeaksFor: true });
    const end = document.querySelector<HTMLButtonElement>('[data-live-end-for-association]')!;
    expect(end.getAttribute('aria-label')).toBe(m.live_viewer_end_label());
    ending.showConfirm.mockResolvedValueOnce(false);
    end.click();
    await settle();
    expect(ending.endLive).not.toHaveBeenCalled();
    end.click();
    await settle();
    expect(ending.showConfirm).toHaveBeenCalledTimes(2);
    expect(ending.endLive).toHaveBeenCalledWith(LIVE.id);
  });

  it('a refused end reaches the holder as a toast, never only the console', async () => {
    await render({ ...LIVE, viewerSpeaksFor: true });
    ending.endLive.mockRejectedValueOnce(new Error('503'));
    document.querySelector<HTMLButtonElement>('[data-live-end-for-association]')!.click();
    await settle();
    expect(ending.showToast).toHaveBeenCalledWith(m.live_viewer_end_failed(), 'error');
  });

  it('carries the report flag in the top bar, outside the video and the status layer', async () => {
    await render();
    const flag = document.querySelector<HTMLElement>('[data-live-report]')!;
    expect(flag.getAttribute('aria-label')).toBe(m.live_report_button());
    expect(flag.closest('[data-live-video]')).toBeNull();
    expect(flag.closest('[role="status"]')).toBeNull();
    expect(viewer().contains(flag)).toBe(true);
  });

  it("the sound toggle is the kit's speaker and sets the app's one sound answer", async () => {
    await render();
    const button = document.querySelector<HTMLButtonElement>('[data-live-sound]')!;
    expect(button.getAttribute('aria-label')).toBe(m.video_sound_label());
    expect(button.getAttribute('aria-pressed')).toBe('false');
    button.click();
    flushSync();
    expect(videoSound.muted).toBe(false);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector<HTMLVideoElement>('[data-live-video]')!.muted).toBe(false);
  });

  /**
   * AN ENGINE'S REFUSAL IS NOT THE READER'S CHOICE (step E): a live whose audible `play()` is refused
   * plays muted, silent for this session - and the remembered "on" stays on this device.
   */
  it('a refused audible start plays muted, and the stored sound stays on', async () => {
    videoSound.setMuted(false);
    expect(localStorage.getItem(VIDEO_SOUND_KEY)).toBe('on');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const play = vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(function (
      this: HTMLMediaElement
    ) {
      return this.muted
        ? Promise.resolve()
        : Promise.reject(new DOMException('no gesture yet', 'NotAllowedError'));
    });
    await render();
    const video = document.querySelector<HTMLVideoElement>('[data-live-video]')!;
    expect(play).toHaveBeenCalled();
    expect(video.muted).toBe(true);
    expect(videoSound.muted).toBe(true);
    // The element's own `volumechange`, as a viewer forwards it, writes nothing either.
    video.dispatchEvent(new Event('volumechange'));
    expect(localStorage.getItem(VIDEO_SOUND_KEY)).toBe('on');
  });

  /** THE LIVE STARTS WITH SOUND (owner, 2026-11-19), a hand mute holds, a cold engine gets the button. */
  describe('the sound at open', () => {
    const activation = (hasBeenActive: boolean) =>
      Object.defineProperty(navigator, 'userActivation', {
        value: { hasBeenActive },
        configurable: true,
      });
    afterEach(() => Reflect.deleteProperty(navigator, 'userActivation'));

    it('opens audible with no button, and gives the app its answer back at close', async () => {
      activation(true);
      videoSound.setMuted(false);
      const stored = localStorage.getItem(VIDEO_SOUND_KEY);
      await render();
      expect(videoSound.muted).toBe(false);
      expect(document.querySelector<HTMLVideoElement>('[data-live-video]')!.muted).toBe(false);
      expect(document.querySelector('[data-live-enable-sound]')).toBeNull();
      expect(localStorage.getItem(VIDEO_SOUND_KEY), 'opening a live writes nothing').toBe(stored);
      unmount(mounted.pop()!);
      expect(videoSound.muted, 'the audible feed is the answer after the live').toBe(false);
      expect(localStorage.getItem(VIDEO_SOUND_KEY)).toBe(stored);
    });

    it('a hand mute inside the live stays inside it: the app answer is back at close', async () => {
      activation(true);
      videoSound.setMuted(false);
      await render();
      const stored = localStorage.getItem(VIDEO_SOUND_KEY);
      document.querySelector<HTMLButtonElement>('[data-live-sound]')!.click();
      flushSync();
      expect(videoSound.muted).toBe(true);
      expect(
        localStorage.getItem(VIDEO_SOUND_KEY),
        'the speaker inside a live writes nothing'
      ).toBe(stored);
      unmount(mounted.pop()!);
      expect(videoSound.muted).toBe(false);
    });

    it('a play() rejected with another error than NotAllowedError is not retried muted', async () => {
      activation(true);
      videoSound.setMuted(false);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const refusedBefore = videoSound.refusedStarts;
      const play = vi
        .mocked(HTMLMediaElement.prototype.play)
        .mockRejectedValue(new DOMException('no decoder', 'NotSupportedError'));
      await render();
      expect(videoSound.muted).toBe(false);
      expect(videoSound.refusedStarts).toBe(refusedBefore);
      expect(document.querySelector('[data-live-enable-sound]')).toBeNull();
      expect(play).toHaveBeenCalled();
    });

    it('stays muted for a viewer who muted by hand this session, from an audible feed', async () => {
      activation(true);
      videoSound.setMuted(false);
      // A first live: the reader mutes inside it; closing puts the audible feed back, flag kept.
      await render();
      document.querySelector<HTMLButtonElement>('[data-live-sound]')!.click();
      flushSync();
      unmount(mounted.pop()!);
      expect(videoSound.muted, 'the feed is audible again').toBe(false);
      await render();
      expect(videoSound.muted, 'the second live opens as the reader left it').toBe(true);
      expect(document.querySelector<HTMLVideoElement>('[data-live-video]')!.muted).toBe(true);
      expect(document.querySelector('[data-live-enable-sound]')).toBeNull();
    });

    it('the feed never sees the live answer while the viewer tears down', async () => {
      activation(true);
      // A feed that is silent WITHOUT a hand mute (an engine-refused start), so the live opens audible.
      videoSound.setMuted(false);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      videoSound.muteForRefusedStart();
      const seen: boolean[] = [];
      // `followVideoSound`'s teardown calls commitLevel, then the feed resumes: record the answer at
      // that very moment.
      vi.spyOn(videoSound, 'commitLevel').mockImplementation(() => {
        seen.push(videoSound.muted);
      });
      await render();
      expect(videoSound.muted, 'inside the live: audible').toBe(false);
      unmount(mounted.pop()!);
      expect(seen.length, 'the action teardown ran').toBeGreaterThan(0);
      expect(seen, 'the feed answer was already back when the feed resumed').toEqual(
        seen.map(() => true)
      );
    });

    it('offers "Activer le son" when no gesture has happened, and the button turns it on', async () => {
      activation(false);
      videoSound.setMuted(false);
      await render();
      const button = document.querySelector<HTMLButtonElement>('[data-live-enable-sound]')!;
      expect(button.textContent).toContain(m.live_viewer_enable_sound());
      button.click();
      flushSync();
      expect(videoSound.muted).toBe(false);
      expect(document.querySelector('[data-live-enable-sound]')).toBeNull();
    });

    it('a refused play() warns with the count, mutes, and offers the button', async () => {
      activation(true);
      videoSound.setMuted(false);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(function (
        this: HTMLMediaElement
      ) {
        return this.muted
          ? Promise.resolve()
          : Promise.reject(new DOMException('no gesture yet', 'NotAllowedError'));
      });
      const refusedBefore = videoSound.refusedStarts;
      await render();
      expect(videoSound.muted).toBe(true);
      expect(videoSound.refusedStarts).toBe(refusedBefore + 1);
      expect(warn.mock.calls.some((c) => String(c[0]).includes('NotAllowedError'))).toBe(true);
      expect(document.querySelector('[data-live-enable-sound]')).not.toBeNull();
    });

    it('lays the reactions in a row in landscape, a column in portrait', async () => {
      await render();
      const bar = document.querySelector<HTMLElement>('[data-live-reactions]')!;
      expect(bar.classList.contains('flex-col')).toBe(true);
      expect(bar.classList.contains('landscape:flex-row')).toBe(true);
    });
  });

  /** A TAP NEVER MUTES (owner, 2026-11-10): it turns a muted sound on, with its glyph. */
  it('a tap on the picture turns the sound on, shows it, and never turns it off', async () => {
    await render();
    const video = document.querySelector<HTMLVideoElement>('[data-live-video]')!;
    const tapPicture = () => {
      video.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0 })
      );
      video.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
      video.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      flushSync();
    };
    tapPicture();
    expect(videoSound.muted).toBe(false);
    expect(video.muted).toBe(false);
    expect(document.querySelector('[data-video-glyph]')!.getAttribute('data-video-glyph')).toBe(
      'sound-on'
    );
    tapPicture();
    expect(videoSound.muted, 'a second tap leaves the sound on').toBe(false);
    expect(video.muted).toBe(false);
  });

  it("a dry buffer draws the kit's spinner over the last frame, and the next segment takes it away", async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    // The broadcaster stores segment 2 only once the test says so.
    let stored = false;
    const plain = deps.fetchManifest!;
    deps.fetchManifest = vi.fn(async (...args: Parameters<typeof plain>) => {
      const answer = await plain(...args);
      return stored
        ? { ...answer, nextIndex: 3, segments: [{ index: 2, name: 'c', bytes: 1 }] }
        : answer;
    });
    await render();
    const el = document.querySelector<HTMLVideoElement>('[data-live-video]')!;
    const spinner = () => document.querySelector('[data-video-buffering]');
    expect(spinner()).toBeNull();
    // The join held [0, 6]; the picture played to its end and the engine waits: starved.
    el.currentTime = 6;
    el.dispatchEvent(new Event('waiting'));
    await settle();
    expect(spinner()).not.toBeNull();
    expect(stateOf()).toBe('playing');
    // A poll with nothing new: still the spinner, never a loop.
    timers.shift()!();
    await settle();
    expect(spinner()).not.toBeNull();
    expect(el.currentTime).toBe(6);
    // The next segment arrives: appended, the picture resumes where it stopped, no spinner.
    stored = true;
    timers.shift()!();
    await settle();
    expect(spinner()).toBeNull();
    expect(el.currentTime).toBe(6);
    expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes(': stalled '))).toBe(
      true
    );
    // The short margin it resumed on is rebuilt by playing slower, the voice kept.
    expect(el.playbackRate).toBe(0.9);
    expect(el.preservesPitch).toBe(true);
  });

  it('Escape closes it and the seat goes back', async () => {
    const { onClose } = await render();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onClose).toHaveBeenCalled();
    unmount(mounted.pop()!);
    expect(deps.leaveSeat).toHaveBeenCalledWith(LIVE.id);
  });

  it('the chat rides the manifest poll: a line drawn, a tap sent as one burst at the next tick, gone on the end', async () => {
    const plain = deps.fetchManifest!;
    deps.fetchManifest = vi.fn(async (...args: Parameters<typeof plain>) => {
      const manifest: LiveManifest = await plain(...args);
      const first = args[2]?.messagesAfter === undefined;
      return {
        ...manifest,
        chat: {
          messages: first
            ? [
                {
                  id: 'm-1',
                  seq: 1,
                  authorId: 'b'.repeat(64),
                  clientId: '33333333-3333-4333-8333-333333333333',
                  sealed: 'S:bonjour',
                  createdAt: '2026-10-19T10:01:00.000Z',
                },
              ]
            : [],
          messagesCursor: 1,
          reactions: [],
          reactionsCursor: 0,
        },
      };
    });
    await render();
    expect(vi.mocked(deps.fetchManifest).mock.calls[0][2]).toEqual({
      messagesAfter: undefined,
      reactionsAfter: undefined,
    });
    expect(document.querySelector('[data-live-chat-line="m-1"]')?.textContent).toContain('bonjour');
    expect(document.querySelector('[data-live-chat-composer]')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('[data-live-reaction="canari"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-live-reaction="canari"]')!.click();
    expect(chatDeps.postReactions).not.toHaveBeenCalled();
    timers.shift()!();
    await settle();
    expect(chatDeps.postReactions).toHaveBeenCalledTimes(1);
    expect(vi.mocked(chatDeps.postReactions!).mock.calls[0][2]).toEqual({ canari: 2 });
    expect(vi.mocked(deps.fetchManifest).mock.calls.at(-1)![2]).toEqual({
      messagesAfter: 1,
      reactionsAfter: 0,
    });

    manifestErrors.push(refusal('ended', 410));
    timers.shift()!();
    await settle();
    expect(document.querySelector('[data-live-chat]')).toBeNull();
  });

  it('the chat toggle hides the lines and keeps the reactions', async () => {
    await render();
    const toggle = document.querySelector<HTMLButtonElement>('[data-live-chat-toggle]')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    toggle.click();
    flushSync();
    expect(document.querySelector('[data-live-chat]')).toBeNull();
    expect(document.querySelector('[data-live-reactions]')).not.toBeNull();
  });

  it('the chat withheld from a named reader (the comments rule): no chat area, no toggle, no line saying so - the reactions stay', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const plainLive = deps.fetchLive!;
    deps.fetchLive = vi.fn(async (...args: Parameters<typeof plainLive>) => ({
      ...(await plainLive(...args)),
      chatWithheld: true,
    }));
    const plain = deps.fetchManifest!;
    deps.fetchManifest = vi.fn(async (...args: Parameters<typeof plain>) => ({
      ...(await plain(...args)),
      chat: {
        messages: [],
        messagesCursor: 7,
        reactions: [],
        reactionsCursor: 0,
        withheld: true as const,
      },
    }));
    await render();
    expect(stateOf()).toBe('playing');
    expect(document.querySelector('[data-live-chat]')).toBeNull();
    expect(document.querySelector('[data-live-chat-toggle]')).toBeNull();
    expect(document.querySelector('[data-live-reactions]')).not.toBeNull();
    expect(document.querySelector('[data-live-reaction="canari"]')).not.toBeNull();
  });

  it('the composer carries the replay notice only when the live answer says the chat is kept (the server switch, no probe)', async () => {
    await render();
    expect(document.querySelector('[data-live-chat-replay-notice]')).toBeNull();
    document.body.innerHTML = '';
    const plainLive = deps.fetchLive!;
    deps.fetchLive = vi.fn(async (...args: Parameters<typeof plainLive>) => ({
      ...(await plainLive(...args)),
      replayChatKept: true,
    }));
    await render();
    expect(document.querySelector('[data-live-chat-replay-notice]')).not.toBeNull();
  });

  /** Every manifest carries one line from another member. */
  function withOneLine() {
    const plain = deps.fetchManifest!;
    deps.fetchManifest = vi.fn(async (...args: Parameters<typeof plain>) => ({
      ...(await plain(...args)),
      chat: {
        messages: [
          {
            id: 'm-1',
            seq: 1,
            authorId: 'b'.repeat(64),
            clientId: '33333333-3333-4333-8333-333333333333',
            sealed: 'S:bonjour',
            createdAt: '2026-10-19T10:01:00.000Z',
          },
        ],
        messagesCursor: 1,
        reactions: [],
        reactionsCursor: 0,
      },
    }));
  }

  it("a chat write answered 410 shows the player's end screen, not a failed line", async () => {
    chatDeps.postReactions = vi.fn(async () => {
      throw refusal('ended', 410);
    });
    await render();
    expect(stateOf()).toBe('playing');
    document.querySelector<HTMLButtonElement>('[data-live-reaction="canari"]')!.click();
    timers.shift()!();
    await settle();
    expect(chatDeps.postReactions).toHaveBeenCalledTimes(1);
    expect(stateOf()).toBe('ended');
    expect(document.body.textContent).toContain(m.live_viewer_ended_title());
    expect(document.querySelector('[data-live-chat]')).toBeNull();
  });

  it("a chat write answered 410 with endReason 'cut' shows the cut screen, as the player's own poll would", async () => {
    chatDeps.postReactions = vi.fn(async () => {
      throw new LiveRefusalError(410, 'LIVE_ENDED', '', 'ended', null, null, null, 'cut');
    });
    await render();
    document.querySelector<HTMLButtonElement>('[data-live-reaction="canari"]')!.click();
    timers.shift()!();
    await settle();
    expect(stateOf()).toBe('ended');
    expect(document.body.textContent).toContain(m.live_viewer_cut_title());
    expect(document.body.textContent).not.toContain(m.live_viewer_ended_title());
  });

  it('a chat write refused for that write alone (429) leaves the live playing', async () => {
    chatDeps.postReactions = vi.fn(async () => {
      throw refusal('rate-limited', 429);
    });
    await render();
    document.querySelector<HTMLButtonElement>('[data-live-reaction="canari"]')!.click();
    timers.shift()!();
    await settle();
    expect(chatDeps.postReactions).toHaveBeenCalledTimes(1);
    expect(stateOf()).toBe('playing');
  });

  it('a moderator elsewhere, or one not told, sees no hide button: an absent field is false', async () => {
    withOneLine();
    setContentModerator(true);
    await render();
    expect(document.querySelector('[data-live-chat-line="m-1"]')).not.toBeNull();
    document
      .querySelector<HTMLButtonElement>('[data-live-chat-line="m-1"] [data-live-chat-line-toggle]')
      ?.click();
    flushSync();
    expect(document.querySelector('[data-live-chat-hide]')).toBeNull();
  });

  it('the hide button is for the moderators of THIS live: served viewerModerates', async () => {
    withOneLine();
    chatDeps.hideMessage = vi.fn(async (liveId: string, messageId: string) => ({
      liveId,
      messageId,
      hidden: true as const,
      closedReports: 0,
    }));
    await render({ ...LIVE, viewerModerates: true });
    document
      .querySelector<HTMLButtonElement>('[data-live-chat-line="m-1"] [data-live-chat-line-toggle]')!
      .click();
    flushSync();
    document
      .querySelector<HTMLButtonElement>('[data-live-chat-line="m-1"] [data-live-chat-hide]')!
      .click();
    await settle();
    expect(chatDeps.hideMessage).toHaveBeenCalledWith(LIVE.id, 'm-1');
  });

  it('holds the orientation for its whole mount (auto) and gives it back on unmount', async () => {
    const sent: string[] = [];
    resetScreenOrientationForTest();
    (window as Window & { canariOrientation?: unknown }).canariOrientation = {
      set: (mode: string) => sent.push(mode),
    };
    await render();
    expect(sent).toEqual(['auto']);
    unmount(mounted.pop()!);
    flushSync();
    expect(sent).toEqual(['auto', 'portrait']);
    delete (window as Window & { canariOrientation?: unknown }).canariOrientation;
    resetScreenOrientationForTest();
  });

  it('draws the rotate button while playing and not on a final screen', async () => {
    resetScreenOrientationForTest();
    (window as Window & { canariOrientation?: unknown }).canariOrientation = { set: () => {} };
    await render();
    expect(document.querySelector('[data-rotate-button]')).not.toBeNull();
    unmount(mounted.pop()!);
    document.body.innerHTML = '';
    manifestErrors.push(refusal('ended', 410));
    await render();
    expect(stateOf()).toBe('ended');
    expect(document.querySelector('[data-rotate-button]')).toBeNull();
    delete (window as Window & { canariOrientation?: unknown }).canariOrientation;
    resetScreenOrientationForTest();
  });
});
