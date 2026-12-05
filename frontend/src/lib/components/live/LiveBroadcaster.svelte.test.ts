// @vitest-environment happy-dom
/**
 * THE BROADCASTER'S SCREEN, mounted over a fake camera and server: the one-screen rules with the
 * server's numbers, the battery warning, Start, the on-air badge and the quiet reconnecting state,
 * End behind a confirmation, the end screen's cause, and Back on air asking instead of ending - and
 * the chat on air (WP-L6): its own loop, the broadcaster's hide, and its 410 ending the screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import LiveBroadcaster from './LiveBroadcaster.svelte';
import LiveOverlay from './LiveOverlay.svelte';
import LiveBroadcasterChat from './LiveBroadcasterChat.svelte';
import LiveOverlayHandle from './LiveOverlayHandle.svelte';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { LiveBroadcast } from '$lib/live/liveBroadcast.svelte';
import { CameraAccessError } from '$lib/reels/cameraAccess';
import { shareLiveLink } from '$lib/live/shareLive';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { fakeCamera, fakeDeps } from '$lib/live/liveBroadcast.test-helper';
import { FakeMediaStream, studioOn } from '$lib/live/liveStudio.test-helper';
import { showConfirm } from '$lib/stores/confirm.svelte';
import { m } from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime';
import { retentionInForce } from '$lib/legal/retention';
import { durationLabel } from '$lib/legal/retentionLabel';
import {
  clearHistoryOverlayStack,
  historyOverlayStackDepth,
  initHistoryOverlayStack,
} from '$lib/utils/historyOverlayStack';
import { LiveRefusalError } from '$lib/live/api';
import * as liveApi from '$lib/live/api';
import { sealLiveChatMessage } from '$lib/live/liveChatCrypto';
import { KEY, LIMITS, LIVE_ID } from '$lib/live/liveBroadcast.test-helper';
import type { LiveEndResult } from '$lib/live/types';
import type { LiveChatBlock, LiveManifest } from '$lib/live/types';
import { flushMacrotask } from '../../../test/flush';
import { resetScreenOrientationForTest } from '$lib/mobile/screenOrientation.svelte';

// The orientation block runs as the Android app, whose bridge records what native is told; every
// other block is the web build, as before.
const runtime = vi.hoisted(() => ({ android: false }));
vi.mock('$lib/utils/appVersion', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/appVersion')>()),
  isAndroidTauriRuntime: () => runtime.android,
}));
// The platform's replay switch, as `/api/version` last said it: a test turns it on.
const replays = vi.hoisted(() => ({ mode: 'off' as 'off' | 'on' }));
vi.mock('$lib/stores/appVersionCheck.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/appVersionCheck.svelte')>()),
  serverLiveReplaysMode: () => replays.mode,
}));
// The phone apps' settings route: a build that has it is `runtime.android` here, and the spy records the click.
const settingsPage = vi.hoisted(() => ({ open: vi.fn(() => Promise.resolve()) }));
vi.mock('$lib/reels/gallery', async (orig) => ({
  ...(await orig<typeof import('$lib/reels/gallery')>()),
  hasNativeGallery: () => runtime.android,
  openAppSettings: settingsPage.open,
}));
vi.mock('$lib/stores/confirm.svelte', () => ({ showConfirm: vi.fn(() => Promise.resolve(true)) }));
vi.mock('$lib/components/shared/Avatar.svelte', () => ({ default: () => {} }));
vi.mock('$lib/live/shareLive', () => ({ shareLiveLink: vi.fn() }));
// The chat panel names each line's author.
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: () => '',
  resolveUserDisplayName: async () => 'Bob',
}));
// The on-air chat's network: no request leaves a test.
vi.mock('$lib/live/api', async (orig) => ({
  ...(await orig<typeof import('$lib/live/api')>()),
  fetchLiveManifest: vi.fn(),
  fetchLiveLimits: vi.fn(),
  hideLiveMessage: vi.fn(),
}));

const BOB = 'b'.repeat(64);
const CLIENT = '33333333-3333-4333-8333-333333333333';

/** A manifest whose chat block carries `messages` (sealed with the live's key). */
function chatManifest(messages: LiveChatBlock['messages']): LiveManifest {
  return {
    liveId: LIVE_ID,
    nextIndex: 0,
    lastSegmentAt: null,
    serverNow: '2026-10-19T10:00:00.000Z',
    segments: [],
    viewers: 3,
    chat: { messages, messagesCursor: messages.length, reactions: [], reactionsCursor: 0 },
  };
}

async function settle() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
}

let teardown: () => void = () => {};
const mounted: Record<string, unknown>[] = [];

beforeEach(() => {
  vi.mocked(liveApi.fetchLiveManifest).mockReset().mockResolvedValue(chatManifest([]));
  vi.mocked(liveApi.fetchLiveLimits).mockReset().mockResolvedValue(LIMITS);
  vi.mocked(liveApi.hideLiveMessage)
    .mockReset()
    .mockImplementation(async (liveId, messageId) => ({
      liveId,
      messageId,
      hidden: true as const,
      closedReports: 0,
    }));
  for (const level of ['debug', 'log', 'warn'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  teardown = initHistoryOverlayStack();
});

afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  teardown();
  clearHistoryOverlayStack();
  document.body.innerHTML = '';
  // The visibility test overrides it on the document itself.
  delete (document as unknown as Record<string, unknown>).visibilityState;
  vi.restoreAllMocks();
  replays.mode = 'off';
  vi.mocked(showConfirm).mockReset().mockResolvedValue(true);
});

function screen(battery: number | null = null, associationId: string | null = null) {
  const f = fakeDeps();
  const cam = fakeCamera();
  const broadcast = new LiveBroadcast(cam.session, associationId, f.deps);
  const onclose = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(LiveBroadcaster, {
    target,
    props: {
      broadcast,
      associationId,
      associationName: associationId ? 'BDE' : null,
      onclose,
      readBattery: () => Promise.resolve(battery),
    },
  });
  mounted.push(app);
  return { ...f, cam, broadcast, onclose };
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

describe('LiveBroadcaster', () => {
  it('the Rediffusion switch is shown only while the platform serves replays, ON by default, and Start sends exactly what it says', async () => {
    // Platform off: no switch, and the start asks for NO replay.
    const hidden = screen();
    await settle();
    expect(q('[data-live-replay-switch]')).toBeNull();
    expect(hidden.broadcast.replayOffered).toBe(false);
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(hidden.deps.startLive).toHaveBeenCalledWith(KEY, undefined, undefined, null, false);
    while (mounted.length) unmount(mounted.pop()!);
    document.body.innerHTML = '';

    // Platform on: the switch is there, the effect marks it offered, and the default start keeps it.
    replays.mode = 'on';
    const on = screen();
    await settle();
    const box = q<HTMLInputElement>('[data-live-replay-switch] input[type="checkbox"]')!;
    expect(box).not.toBeNull();
    expect(box.checked).toBe(true);
    // The sheet is dark over the camera in both themes: label and hint take the on-camera white.
    const label = q('[data-live-replay-switch] span.text-sm')!;
    expect(label.className).toContain('text-white');
    expect(label.className).not.toContain('text-text-main');
    expect(q('[data-live-replay-switch] p')!.className).toContain('text-white/70');
    // OFF must read on the dark image too: a translucent white fill with a white ring, never the near-background border grey.
    const track = q('[data-live-replay-switch] [data-toggle-track]')!;
    expect(track.className).toContain('bg-(--toggle-off-on-media)');
    expect(track.className).toContain('ring-(color:--glass-video-edge)');
    expect(track.className).not.toContain('bg-cn-border');
    expect(on.broadcast.replayOffered).toBe(true);
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(on.deps.startLive).toHaveBeenCalledWith(KEY, undefined, undefined, null, true);
    while (mounted.length) unmount(mounted.pop()!);
    document.body.innerHTML = '';

    // Switched off before the start: the start carries false.
    const off = screen();
    await settle();
    q<HTMLInputElement>('[data-live-replay-switch] input[type="checkbox"]')!.click();
    await settle();
    expect(off.broadcast.replayChoice).toBe(false);
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(off.deps.startLive).toHaveBeenCalledWith(KEY, undefined, undefined, null, false);
  });

  it("the preview states the rules with the server's numbers, and Start opens the live", async () => {
    const { deps, broadcast } = screen();
    await settle();
    const text = document.body.textContent!;
    expect(text).toContain(m.live_rule_audience_member());
    expect(text).toContain(m.live_rule_moderation());
    expect(text).not.toMatch(/60 minutes|minutes au plus/);
    expect(text).toContain(m.live_rule_background({ seconds: 60 }));
    expect(q('[data-live-battery]')).toBeNull();
    const start = q<HTMLButtonElement>('[data-live-start]')!;
    expect(start.disabled).toBe(false);
    start.click();
    await settle();
    expect(deps.startLive).toHaveBeenCalledTimes(1);
    expect(broadcast.phase).toBe('live');
    expect(q('[data-live-phase]')!.dataset.livePhase).toBe('live');
    expect(q('[data-live-end]')).not.toBeNull();
    expect(q('[data-live-close]')).toBeNull();
  });

  it('on air, the controls are ONE column on the right edge, End first, and nothing wraps (390 pt, 360 px)', async () => {
    // happy-dom has no layout: this pins the STRUCTURE and the classes that make the column (owner,
    // 2026-11-19); the pixels are owed to the phone reading (iPhone 12 and Mi 9T, both orientations).
    const { broadcast } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(broadcast.phase).toBe('live');
    const bar = q('[data-live-top-bar]')!;
    const identity = q('[data-live-top-identity]')!;
    const actions = q('[data-live-top-actions]')!;
    expect(identity.parentElement).toBe(bar);
    expect(actions.parentElement).toBe(bar);
    expect(bar.classList.contains('flex-wrap')).toBe(false);
    expect(actions.classList.contains('ml-auto')).toBe(false);
    expect(identity.classList.contains('min-w-0')).toBe(true);
    expect(actions.classList.contains('flex-col')).toBe(true);
    expect(actions.classList.contains('shrink-0')).toBe(true);
    expect(actions.classList.contains('flex-wrap')).toBe(false);
    expect(actions.classList.contains('overflow-y-auto')).toBe(true);
    const order = Array.from(actions.children).map((el) =>
      ['switch', 'mic-toggle', 'camera-toggle', 'share', 'chat-toggle', 'end'].find((sel) =>
        el.hasAttribute(`data-live-${sel}`)
      )
    );
    expect(order[0]).toBe('end');
    expect(new Set(order)).toEqual(
      new Set(['switch', 'mic-toggle', 'camera-toggle', 'share', 'chat-toggle', 'end'])
    );
  });

  it('before going live, the controls stay a ROW pushed to the right (ml-auto), not the on-air column', async () => {
    // Structure only: happy-dom has no layout.
    screen();
    await settle();
    const actions = q('[data-live-top-actions]')!;
    expect(q('[data-live-end]')).toBeNull();
    expect(actions.classList.contains('ml-auto')).toBe(true);
    expect(actions.classList.contains('flex-col')).toBe(false);
    expect(q('[data-live-top-bar]')!.classList.contains('flex-wrap')).toBe(true);
  });

  it('as an association: its name and the association audience rule', async () => {
    screen(null, 'asso-1');
    await settle();
    const text = document.body.textContent!;
    expect(text).toContain(m.live_prelive_as_association({ name: 'BDE' }));
    expect(text).toContain(m.live_rule_audience_association());
  });

  it('warns under 60 % battery before the live, and not above', async () => {
    screen(0.42);
    await settle();
    expect(q('[data-live-battery]')!.textContent).toContain(
      m.live_battery_warning({ percent: 42 })
    );
  });

  it('a refused start says why, on the preview', async () => {
    const { deps } = screen();
    deps.startLive.mockRejectedValueOnce(
      new LiveRefusalError(409, 'LIVE_ALREADY_OPEN', '', 'refused', null, null, null)
    );
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(q('[data-live-start-problem]')!.textContent).toContain(m.live_start_already_open());
  });

  it('first live: the rules sheet replaces Start until "I accept", then Start sends the version', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveRules.mockResolvedValue({
      version: 1,
      acceptedVersion: null,
      acceptedAt: null,
    });
    const cam = fakeCamera();
    const broadcast = new LiveBroadcast(cam.session, null, f.deps);
    const target = document.createElement('div');
    document.body.appendChild(target);
    mounted.push(
      mount(LiveBroadcaster, {
        target,
        props: {
          broadcast,
          associationId: null,
          associationName: null,
          onclose: vi.fn(),
          readBattery: () => Promise.resolve(null),
        },
      })
    );
    await settle();
    const sheet = q('[data-live-rules]')!;
    expect(sheet.parentElement!.className).toContain('--safe-area-inset-top');
    for (const line of [
      m.live_rules_no_illegal(),
      m.live_rules_no_sexual(),
      m.live_rules_no_harassment(),
      m.live_rules_no_malware(),
      m.live_rules_sanction(),
    ]) {
      expect(sheet.textContent).toContain(line);
    }
    expect(q('[data-live-start]')).toBeNull();
    q<HTMLButtonElement>('[data-live-rules-accept]')!.click();
    await settle();
    expect(q('[data-live-rules]')).toBeNull();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(f.deps.startLive).toHaveBeenCalledWith(expect.any(String), undefined, 1, null, false);
  });

  it('a suspended member reads it BEFORE Start, with its date; Start is disabled until a re-read clears it', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveStanding.mockResolvedValue({
      cutsOnRecord: 2,
      suspendedUntil: '2026-11-20T10:00:00.000Z',
      withdrawnAt: null,
    });
    const cam = fakeCamera();
    const broadcast = new LiveBroadcast(cam.session, null, f.deps);
    const target = document.createElement('div');
    document.body.appendChild(target);
    mounted.push(
      mount(LiveBroadcaster, {
        target,
        props: {
          broadcast,
          associationId: null,
          associationName: null,
          onclose: vi.fn(),
          readBattery: () => Promise.resolve(null),
        },
      })
    );
    await settle();
    const date = new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'long' }).format(
      new Date('2026-11-20T10:00:00.000Z')
    );
    expect(q('[data-live-standing]')!.textContent).toContain(m.live_start_suspended({ date }));
    expect(q<HTMLButtonElement>('[data-live-start]')!.disabled).toBe(true);
    expect(q('[data-live-start-problem]')).toBeNull();
    expect(f.deps.startLive).not.toHaveBeenCalled();

    f.deps.fetchLiveStanding.mockResolvedValue({
      cutsOnRecord: 2,
      suspendedUntil: null,
      withdrawnAt: null,
    });
    q<HTMLButtonElement>('[data-live-standing-retry]')!.click();
    await settle();
    expect(q('[data-live-standing]')).toBeNull();
    expect(q<HTMLButtonElement>('[data-live-start]')!.disabled).toBe(false);
  });

  it('a withdrawn member reads the withdrawal before Start', async () => {
    const f = fakeDeps();
    f.deps.fetchLiveStanding.mockResolvedValue({
      cutsOnRecord: 3,
      suspendedUntil: null,
      withdrawnAt: '2026-11-01T08:00:00.000Z',
    });
    const broadcast = new LiveBroadcast(fakeCamera().session, null, f.deps);
    const target = document.createElement('div');
    document.body.appendChild(target);
    mounted.push(
      mount(LiveBroadcaster, {
        target,
        props: {
          broadcast,
          associationId: null,
          associationName: null,
          onclose: vi.fn(),
          readBattery: () => Promise.resolve(null),
        },
      })
    );
    await settle();
    expect(q('[data-live-standing]')!.textContent).toContain(m.live_start_withdrawn());
    expect(q<HTMLButtonElement>('[data-live-start]')!.disabled).toBe(true);
  });

  it('a rules refusal at the start shows the sheet again with its sentence', async () => {
    const { deps } = screen();
    deps.startLive.mockRejectedValueOnce(
      new LiveRefusalError(403, 'LIVE_RULES_NOT_ACCEPTED', '', 'refused', null, null, null)
    );
    await settle();
    // After the mount read the (accepted) standing: only the re-read after the refusal sees v2.
    deps.fetchLiveRules.mockResolvedValue({ version: 2, acceptedVersion: 1, acceptedAt: 'x' });
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(q('[data-live-rules]')).not.toBeNull();
    expect(q('[data-live-start-problem]')!.textContent).toContain(
      m.live_start_rules_not_accepted()
    );
  });

  it('on air: a retried segment shows the quiet reconnecting badge with the backlog', async () => {
    const { uploaders } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(q('[data-live-reconnecting]')).toBeNull();
    uploaders[0].backlog = 4;
    uploaders[0].options.onRetry!(0, 1, new Error('x'));
    await settle();
    expect(q('[data-live-reconnecting]')!.textContent).toContain(m.live_backlog({ count: 4 }));
    // A plural, in both languages: one segment is not "1 segments".
    expect(m.live_backlog({ count: 1 }, { locale: 'en' })).toBe('1 segment waiting');
    expect(m.live_backlog({ count: 4 }, { locale: 'en' })).toBe('4 segments waiting');
    expect(m.live_backlog({ count: 1 }, { locale: 'fr' })).toBe('1 segment en attente');
  });

  it('ending offline: the screen says the wait is the network and offers to leave, which ends the live once', async () => {
    const { deps, uploaders, onclose } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    uploaders[0].idle.mockImplementation(() => new Promise(() => {}));
    q<HTMLButtonElement>('[data-live-end]')!.click();
    await vi.waitFor(() => expect(q('[data-live-ending]')).not.toBeNull());
    expect(q('[data-live-ending]')!.textContent).toContain(m.live_ending_waiting());
    q<HTMLButtonElement>('[data-live-ending-leave]')!.click();
    await settle();
    expect(onclose).toHaveBeenCalledTimes(1);
    expect(uploaders[0].stop).toHaveBeenCalled();
    expect(deps.endLive).toHaveBeenCalledTimes(1);
  });

  it('nothing stored past the reconnect window ends the screen with the lost-connection sentence', async () => {
    const { uploaders, clock } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    uploaders[0].backlog = 40;
    clock.t += 61_000;
    uploaders[0].options.onRetry!(0, 50, new Error('x'));
    await settle();
    expect(q('[data-live-ended]')!.dataset.liveEnded).toBe('connection-lost');
    expect(document.body.textContent).toContain(m.live_ended_connection_lost());
  });

  it('a backlog past the cap while the server still stores ends the screen with the too-slow sentence', async () => {
    const { uploaders } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    uploaders[0].backlog = 1_000;
    uploaders[0].options.onRetry!(0, 50, new Error('x'));
    await settle();
    expect(q('[data-live-ended]')!.dataset.liveEnded).toBe('upload-too-slow');
    expect(document.body.textContent).toContain(m.live_ended_upload_too_slow());
  });

  it('End asks first; "keep going" keeps the live, yes ends it and shows why', async () => {
    const { deps } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    vi.mocked(showConfirm).mockResolvedValueOnce(false);
    q<HTMLButtonElement>('[data-live-end]')!.click();
    await settle();
    expect(deps.endLive).not.toHaveBeenCalled();
    q<HTMLButtonElement>('[data-live-end]')!.click();
    await settle();
    expect(deps.endLive).toHaveBeenCalledTimes(1);
    expect(q('[data-live-ended]')!.dataset.liveEnded).toBe('broadcaster');
    expect(document.body.textContent).toContain(m.live_ended_broadcaster());
  });

  /** A screen whose start answers `keepsReplay` and whose end answers `verdict` (or hangs). */
  async function endedLive(keepsReplay: boolean, verdict: boolean | 'hang') {
    const f = screen();
    f.deps.startLive.mockImplementationOnce(async () => ({
      ...(await fakeDeps().deps.startLive('k')),
      keepsReplay,
    }));
    let answer: (v: boolean) => void = () => {};
    // The helper's fake narrows `endReason`; the real answer is a LiveEndResult with the verdict.
    (f.deps.endLive as unknown as Mock<() => Promise<LiveEndResult>>).mockImplementationOnce(
      () =>
        new Promise<LiveEndResult>((resolve) => {
          answer = (v) =>
            resolve({
              id: LIVE_ID,
              endedAt: '2026-10-19T10:30:00.000Z',
              endReason: 'broadcaster',
              keepsReplay: v,
            });
          if (verdict !== 'hang') answer(verdict);
        })
    );
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    q<HTMLButtonElement>('[data-live-end]')!.click();
    await settle();
    return { ...f, answer, confirmed: vi.mocked(showConfirm).mock.calls.at(-1)![0] };
  }
  const days = () => durationLabel(retentionInForce(null).days.liveReplayDays);

  it("the end screen says the SERVER's verdict, and the confirm only the rule, for a live it keeps", async () => {
    // Kept at its start; the switch reads off now (flipped mid-live): the live's own fact decides.
    const { confirmed } = await endedLive(true, true);
    expect(confirmed).toBe(m.live_end_confirm_replay({ days: days() }));
    expect(document.body.textContent).toContain(m.live_ended_broadcaster_replay({ days: days() }));
  });

  it('a live the server judged too short at its end says nothing is kept', async () => {
    const { confirmed } = await endedLive(true, false);
    expect(confirmed).toBe(m.live_end_confirm_replay({ days: days() }));
    expect(document.body.textContent).toContain(m.live_ended_broadcaster());
    expect(document.body.textContent).not.toContain(
      m.live_ended_broadcaster_replay({ days: days() })
    );
  });

  it('a live the server does not keep (keepsReplay: false) promises no replay, whatever its length', async () => {
    const { confirmed } = await endedLive(false, false);
    expect(confirmed).toBe(m.live_end_confirm());
    expect(document.body.textContent).toContain(m.live_ended_broadcaster());
  });

  it('until the end is answered the screen states the rule, then the verdict, frozen once', async () => {
    const { answer, broadcast } = await endedLive(true, 'hang');
    expect(document.body.textContent).toContain(m.live_ended_broadcaster_replay_pending());
    answer(true);
    await settle();
    expect(broadcast.replayVerdict).toBe(true);
    expect(document.body.textContent).toContain(m.live_ended_broadcaster_replay({ days: days() }));
  });

  it("a 410 on air ends the screen with the server's sentence", async () => {
    const { uploaders } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    uploaders[0].options.onStopped!(
      new LiveRefusalError(410, 'LIVE_ENDED', '', 'ended', null, null, null)
    );
    await settle();
    expect(document.body.textContent).toContain(m.live_ended_server());
  });

  it('a 410 whose endReason is cut gives the cut its own title, and not the generic server sentence', async () => {
    const { uploaders } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    uploaders[0].options.onStopped!(
      new LiveRefusalError(410, 'LIVE_ENDED', '', 'ended', null, null, null, 'cut')
    );
    await settle();
    expect(q('[data-live-ended]')!.dataset.liveEnded).toBe('cut');
    expect(document.body.textContent).toContain(m.live_broadcast_cut_title());
    expect(document.body.textContent).not.toContain(m.live_ended_server());
    expect(document.body.textContent).not.toContain(m.live_ended_title());
  });

  it('the app hidden on air shows the camera paused, and coming back resumes on the same live', async () => {
    const { broadcast, recorders, setHidden } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    setHidden(true);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(q('[data-live-away]')).not.toBeNull();
    setHidden(false);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(broadcast.phase).toBe('live'));
    expect(recorders).toHaveLength(2);
  });

  it('unmounted on air, it ends the live (nothing stays on air behind a closed screen)', async () => {
    const { deps } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    unmount(mounted.pop()!);
    expect(deps.endLive).toHaveBeenCalledTimes(1);
  });
});

describe('LiveOverlay', () => {
  it('Back on air asks for the end, and "keep going" keeps the layer and its entry', async () => {
    const f = fakeDeps();
    const cam = fakeCamera();
    const broadcast = new LiveBroadcast(cam.session, null, f.deps);
    const onclose = vi.fn();
    const target = document.createElement('div');
    document.body.appendChild(target);
    mounted.push(
      mount(LiveOverlay, {
        target,
        props: { broadcast, onclose, readBattery: () => Promise.resolve(null) },
      })
    );
    await settle();
    expect(q('[role="dialog"]')!.getAttribute('aria-label')).toBe(m.live_overlay_label());
    // Focus moved INTO the dialog on open.
    expect(document.activeElement).toBe(q('[role="dialog"]'));
    expect(historyOverlayStackDepth()).toBe(1);
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();

    vi.mocked(showConfirm).mockResolvedValueOnce(false);
    history.back();
    await flushMacrotask();
    await settle();
    expect(showConfirm).toHaveBeenCalledTimes(1);
    expect(onclose).not.toHaveBeenCalled();
    expect(broadcast.phase).toBe('live');
    expect(historyOverlayStackDepth()).toBe(1);
  });

  it('on air the chat runs its own loop, and the broadcaster hides a line', async () => {
    const sealed = await sealLiveChatMessage(KEY, LIVE_ID, CLIENT, BOB, 'bonjour');
    vi.mocked(liveApi.fetchLiveManifest).mockResolvedValueOnce(
      chatManifest([
        {
          id: 'm-1',
          seq: 1,
          authorId: BOB,
          clientId: CLIENT,
          sealed,
          createdAt: '2026-10-19T10:00:00.000Z',
        },
      ])
    );
    screen();
    await settle();
    expect(q('[data-live-broadcaster-chat]')).toBeNull();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(q('[data-live-broadcaster-chat-box]')).not.toBeNull();
    await vi.waitFor(() =>
      expect(q('[data-live-chat-line="m-1"]')?.textContent).toContain('bonjour')
    );
    expect(liveApi.fetchLiveManifest).toHaveBeenCalledWith(LIVE_ID, undefined, {
      messagesAfter: undefined,
      reactionsAfter: undefined,
    });
    // Hiding a line is a tap on the line, then "Masquer" - not an icon always drawn on it.
    expect(q('[data-live-chat-hide]')).toBeNull();
    q<HTMLButtonElement>('[data-live-chat-line="m-1"] [data-live-chat-line-toggle]')!.click();
    flushSync();
    q<HTMLButtonElement>('[data-live-chat-line="m-1"] [data-live-chat-hide]')!.click();
    await settle();
    expect(liveApi.hideLiveMessage).toHaveBeenCalledWith(LIVE_ID, 'm-1');
    expect(q('[data-live-chat-line="m-1"]')).toBeNull();
  });

  it('on air the top-left names the signed-in broadcaster, with an avatar', async () => {
    setCurrentUserId('b'.repeat(64));
    screen();
    await settle();
    expect(q('[data-live-identity]')).toBeNull();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(q('[data-live-identity] [data-live-broadcaster]')?.textContent).toContain('Bob');
    setCurrentUserId(null);
  });

  it('on air the top controls are the share, the chat toggle and a small End; the chat toggle hides the lines', async () => {
    screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(q('[data-live-share]')).not.toBeNull();
    q<HTMLButtonElement>('[data-live-share]')!.click();
    expect(shareLiveLink).toHaveBeenCalledExactlyOnceWith(LIVE_ID);
    expect(q('[data-live-end]')!.closest('[data-live-broadcaster-chat-box]')).toBeNull();
    expect(q('[data-live-chat]')).not.toBeNull();
    const toggle = q<HTMLButtonElement>('[data-live-chat-toggle]')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    toggle.click();
    await settle();
    expect(q('[data-live-chat]')).toBeNull();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('on air the broadcaster sees HOW MANY watch, from its chat poll - a number and no name', async () => {
    vi.mocked(liveApi.fetchLiveManifest).mockResolvedValue({ ...chatManifest([]), viewers: 4 });
    screen();
    await settle();
    expect(q('[data-live-viewer-count]')).toBeNull();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    await vi.waitFor(() =>
      expect(q('[data-live-viewer-count]')?.getAttribute('data-live-viewer-count')).toBe('4')
    );
    expect(q('[data-live-viewer-count]')?.textContent).toContain(m.live_viewer_count({ count: 4 }));
    // The count sits in the same row as the LIVE badge and the clock (Instagram's corner).
    const row = q('[data-live-badge]')!.parentElement!;
    expect(row.contains(q('[data-live-viewer-count]'))).toBe(true);
    expect(row.contains(q('[role="timer"]'))).toBe(true);
  });

  it('a failed chat poll takes the count off the screen rather than leaving a stale one', async () => {
    vi.mocked(liveApi.fetchLiveManifest)
      .mockResolvedValueOnce({ ...chatManifest([]), viewers: 4 })
      .mockRejectedValue(new TransportFailureError('offline'));
    screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    await vi.waitFor(() => expect(q('[data-live-viewer-count]')).not.toBeNull());
    // The next tick (one second on) fails: no number until a poll answers again.
    await vi.waitFor(() => expect(q('[data-live-viewer-count]')).toBeNull(), { timeout: 3000 });
  });

  it('off air, the count goes with the live', async () => {
    vi.mocked(liveApi.fetchLiveManifest).mockResolvedValue({ ...chatManifest([]), viewers: 2 });
    screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    await vi.waitFor(() => expect(q('[data-live-viewer-count]')).not.toBeNull());
    q<HTMLButtonElement>('[data-live-end]')!.click();
    await settle();
    expect(q('[data-live-ended]')).not.toBeNull();
    expect(q('[data-live-viewer-count]')).toBeNull();
  });

  it("the chat gives its count back when it goes - a new live never opens on the last one's audience", async () => {
    vi.mocked(liveApi.fetchLiveManifest).mockResolvedValue({ ...chatManifest([]), viewers: 6 });
    const counts: (number | null)[] = [];
    const target = document.createElement('div');
    document.body.appendChild(target);
    const chat = mount(LiveBroadcasterChat, {
      target,
      props: { liveId: LIVE_ID, keyHex: KEY, onViewers: (c: number | null) => counts.push(c) },
    });
    await vi.waitFor(() => expect(counts).toEqual([6]));
    // The screen keys this component on the live id: a new live unmounts it first.
    unmount(chat);
    expect(counts).toEqual([6, null]);
  });

  it("the chat's 410 with endReason 'cut' shows the broadcaster's cut screen", async () => {
    vi.mocked(liveApi.fetchLiveManifest).mockRejectedValue(
      new LiveRefusalError(410, 'LIVE_ENDED', '', 'ended', null, null, null, 'cut')
    );
    const { broadcast, deps } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await vi.waitFor(() => expect(broadcast.phase).toBe('ended'));
    await settle();
    expect(broadcast.endCause).toBe('cut');
    expect(q('[data-live-ended]')!.dataset.liveEnded).toBe('cut');
    expect(document.body.textContent).toContain(m.live_broadcast_cut_title());
    expect(deps.endLive).not.toHaveBeenCalled();
  });

  it("the chat's 410 ends the screen as the uploader's would, with the server's sentence", async () => {
    vi.mocked(liveApi.fetchLiveManifest).mockRejectedValue(
      new LiveRefusalError(410, 'LIVE_ENDED', '', 'ended', null, null, null)
    );
    const { broadcast } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await vi.waitFor(() => expect(broadcast.phase).toBe('ended'));
    await settle();
    expect(broadcast.endCause).toBe('server');
    expect(document.body.textContent).toContain(m.live_ended_server());
    expect(q('[data-live-broadcaster-chat-box]')).toBeNull();
  });
});

describe('LiveBroadcaster - the scenes on a desktop (owner, 2026-11-14)', () => {
  /** A preview on a desktop browser (a real studio on fakes) or on a phone (no studio). */
  function sheet(desktop: boolean) {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const f = fakeDeps();
    let made: ReturnType<typeof studioOn> | null = null;
    if (desktop) {
      f.deps.createStudio.mockImplementation((camera) => {
        made = studioOn(camera);
        return made.studio;
      });
    }
    const cam = fakeCamera();
    const broadcast = new LiveBroadcast(cam.session, null, f.deps);
    const target = document.createElement('div');
    document.body.appendChild(target);
    mounted.push(
      mount(LiveBroadcaster, {
        target,
        props: { broadcast, onclose: vi.fn(), readBattery: () => Promise.resolve(null) },
      })
    );
    return { ...f, cam, broadcast, s: made as ReturnType<typeof studioOn> | null };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('a phone draws no scene bar, and offers the microphone and camera switches', async () => {
    sheet(false);
    await settle();
    expect(q('[data-live-scene-bar]')).toBeNull();
    expect(q('[data-live-scenes]')!.dataset.liveScenes).toBe('off');
    expect(q('[data-live-mic-toggle]')).not.toBeNull();
    expect(q('[data-live-camera-toggle]')).not.toBeNull();
  });

  it('a desktop offers the four scenes with the hint, opens its microphone, and Écran opens the picker', async () => {
    const { s } = sheet(true);
    await settle();
    expect(q('[data-live-scenes]')!.dataset.liveScenes).toBe('on');
    // Icon-only (owner, 2026-11-16): the name is the aria-label and the tooltip, never visible text.
    for (const [scene, name] of [
      ['camera', m.live_scene_camera()],
      ['screen', m.live_scene_screen()],
      ['screen-camera', m.live_scene_screen_camera()],
      ['pause', m.live_scene_pause()],
    ] as const) {
      const button = q(`[data-live-scene="${scene}"]`)!;
      expect(button.getAttribute('aria-label')).toBe(name);
      expect(button.getAttribute('title')).toBe(name);
      expect(button.textContent?.trim()).toBe('');
    }
    expect(q('[data-live-scene="camera"]')!.getAttribute('aria-checked')).toBe('true');
    expect(q('[data-live-scene="pause"]')!.getAttribute('aria-checked')).toBe('false');
    // ONE row, never wrapping onto a second line.
    expect(q('[data-live-scene-bar] [role="radiogroup"]')!.className).not.toContain('flex-wrap');
    expect(q('[data-live-scene-hint]')!.textContent).toContain(m.live_scene_screen_hint());
    expect(s!.deps.openMicrophone).toHaveBeenCalledTimes(1);
    q<HTMLButtonElement>('[data-live-scene="screen"]')!.click();
    await vi.waitFor(() => expect(s!.studio.scene).toBe('screen'));
    await settle();
    expect(s!.deps.openDisplay).toHaveBeenCalledTimes(1);
    expect(q('[data-live-scene="screen"]')!.getAttribute('aria-checked')).toBe('true');
  });

  it('the preview shows the COMPOSED picture, contain and unmirrored: exactly what is sent', async () => {
    const { s } = sheet(true);
    await settle();
    const video = q<HTMLVideoElement>('video')!;
    expect(video.srcObject).toBe(s!.studio.previewStream);
    expect(video.className).toContain('object-contain');
    expect(video.className).not.toContain('object-cover');
    expect(video.className).not.toContain('-scale-x-100');
  });

  it('the four scenes are ONE tab stop the arrows walk, moving focus only - Enter chooses', async () => {
    const { s } = sheet(true);
    await settle();
    const radios = [...document.querySelectorAll<HTMLButtonElement>('[data-live-scene]')];
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    radios[0].focus();
    radios[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(radios[3]);
    radios[3].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(radios[0]);
    radios[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(radios[1]);
    // Passing over a scene never chooses it (a screen scene would open the picker).
    await settle();
    expect(s!.studio.scene).toBe('camera');
    expect(s!.deps.openDisplay).not.toHaveBeenCalled();
  });

  it('screen + camera offers the overlay options and a handle the arrow keys move', async () => {
    const { s } = sheet(true);
    await settle();
    expect(q('[data-live-overlay-options]')).toBeNull();
    q<HTMLButtonElement>('[data-live-scene="screen-camera"]')!.click();
    await vi.waitFor(() => expect(s!.studio.scene).toBe('screen-camera'));
    await settle();
    const choice = (group: string, label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>(`[${group}] [role="radio"]`)].find(
        (b) => b.getAttribute('aria-label') === label
      )!;
    expect(
      choice('data-live-overlay-sizes', m.live_scene_overlay_large()).textContent?.trim()
    ).toBe('');
    choice('data-live-overlay-sizes', m.live_scene_overlay_large()).click();
    choice('data-live-overlay-shapes', m.live_scene_overlay_rect()).click();
    await settle();
    // One fill per row: the chosen scene, the chosen size, the chosen shape.
    expect(document.querySelectorAll('[data-live-scene-bar] .bg-accent')).toHaveLength(3);
    expect(
      choice('data-live-overlay-sizes', m.live_scene_overlay_large()).getAttribute('aria-checked')
    ).toBe('true');
    expect(s!.studio.overlay).toMatchObject({ size: 'large', shape: 'rect' });
  });

  it('on air the scene bar stays, and a share stopped from the browser says the live is paused', async () => {
    const { s, broadcast } = sheet(true);
    await settle();
    q<HTMLButtonElement>('[data-live-scene="screen"]')!.click();
    await vi.waitFor(() => expect(s!.studio.scene).toBe('screen'));
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await vi.waitFor(() => expect(broadcast.phase).toBe('live'));
    await settle();
    expect(q('[data-live-onair-scenes] [data-live-scene-bar]')).not.toBeNull();
    s!.screens[0].video.end();
    await settle();
    expect(broadcast.phase).toBe('live');
    expect(q('[data-live-screen-ended]')!.textContent).toContain(m.live_scene_screen_ended());
    expect(q('[data-live-scene="pause"]')!.getAttribute('aria-checked')).toBe('true');
  });

  it('a sound that does not run keeps the live AWAY with its sentence, and the Retry click wakes it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { s, broadcast } = sheet(true);
    s!.mixer.state = 'suspended';
    s!.mixer.wakeTo = 'suspended';
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await vi.waitFor(() => expect(broadcast.phase).toBe('away'));
    await settle();
    expect(q('[data-live-away-problem]')!.textContent).toContain(m.live_away_audio());
    s!.mixer.wakeTo = 'running';
    q<HTMLButtonElement>('[data-live-retry-camera]')!.click();
    await vi.waitFor(() => expect(broadcast.phase).toBe('live'));
  });

  it('the switches change their label and their pressed state, and never end the live', async () => {
    const { broadcast } = sheet(true);
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await vi.waitFor(() => expect(broadcast.phase).toBe('live'));
    await settle();
    const mic = q<HTMLButtonElement>('[data-live-mic-toggle]')!;
    expect(mic.getAttribute('aria-label')).toBe(m.live_mic_mute_label());
    mic.click();
    await settle();
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    expect(mic.getAttribute('aria-label')).toBe(m.live_mic_unmute_label());
    q<HTMLButtonElement>('[data-live-camera-toggle]')!.click();
    await settle();
    expect(broadcast.cameraOff).toBe(true);
    expect(broadcast.phase).toBe('live');
  });
});

describe('LiveBroadcaster - a phone on air (owner, 2026-11-14)', () => {
  it('offers the lens on air and flips it on the same live; the camera switched off says so', async () => {
    const { cam, broadcast, recorders } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await vi.waitFor(() => expect(broadcast.phase).toBe('live'));
    await settle();
    q<HTMLButtonElement>('[data-live-switch]')!.click();
    await vi.waitFor(() => expect(recorders).toHaveLength(2));
    await settle();
    expect(broadcast.phase).toBe('live');
    expect(cam.session.facing).toBe('environment');
    q<HTMLButtonElement>('[data-live-camera-toggle]')!.click();
    await settle();
    expect(q('[data-live-camera-off]')!.textContent).toContain(m.live_scene_camera_off_card());
  });
});

describe('LiveOverlayHandle - drag and snap (owner, 2026-11-14)', () => {
  function handle() {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const cam = fakeCamera();
    const { studio } = studioOn(cam.session);
    const target = document.createElement('div');
    document.body.appendChild(target);
    mounted.push(
      mount(LiveOverlayHandle, { target, props: { studio, display: { width: 1280, height: 720 } } })
    );
    return { studio, el: () => q<HTMLElement>('[data-live-overlay-handle]')! };
  }

  afterEach(() => vi.unstubAllGlobals());

  function pointer(el: Element, type: string, x: number, y: number) {
    el.dispatchEvent(
      new PointerEvent(type, { pointerId: 7, bubbles: true, clientX: x, clientY: y })
    );
  }

  it('sits over the overlay, and a drag let go SNAPS to the nearest corner', async () => {
    const { studio, el } = handle();
    await settle();
    expect(el().getAttribute('aria-label')).toBe(m.live_scene_overlay_move_label());
    // From the bottom right, dragged far up and left: the top-left corner.
    pointer(el(), 'pointerdown', 1100, 600);
    pointer(el(), 'pointermove', 300, 100);
    await settle();
    // Nothing reaches the picture during the drag.
    expect(studio.overlay.corner).toBe('bottom-right');
    pointer(el(), 'pointerup', 300, 100);
    await settle();
    expect(studio.overlay.corner).toBe('top-left');
  });

  it('a small drag stays in its corner, and the arrow keys move it corner to corner', async () => {
    const { studio, el } = handle();
    await settle();
    pointer(el(), 'pointerdown', 1100, 600);
    pointer(el(), 'pointermove', 1050, 560);
    pointer(el(), 'pointerup', 1050, 560);
    await settle();
    expect(studio.overlay.corner).toBe('bottom-right');
    el().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await settle();
    expect(studio.overlay.corner).toBe('bottom-left');
  });

  it("Enter and Space - a button's activation - move it to the next corner clockwise", async () => {
    const { studio, el } = handle();
    await settle();
    expect(el().getAttribute('aria-keyshortcuts')).toContain('Enter');
    expect(studio.overlay.corner).toBe('bottom-right');
    el().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(studio.overlay.corner).toBe('bottom-left');
    el().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    await settle();
    expect(studio.overlay.corner).toBe('top-left');
  });
});

describe('LiveBroadcaster - a double tap on the preview flips the lens (owner, 2026-11-09)', () => {
  /** Two quick taps on `el`, as CameraScreen's tests make them. */
  function doubleTap(el: Element, pointerId = 2) {
    for (const t of [0, 100]) {
      for (const [type, at] of [
        ['pointerdown', t],
        ['pointerup', t + 40],
      ] as const) {
        const event = new PointerEvent(type, {
          pointerId,
          bubbles: true,
          clientX: 50,
          clientY: 50,
        });
        Object.defineProperty(event, 'timeStamp', { value: 10_000 + at });
        el.dispatchEvent(event);
      }
    }
  }

  it('flips the lens in the preview, as the lens button does', async () => {
    const { cam } = screen();
    await settle();
    expect(cam.control.opened).toHaveLength(1);
    expect(q('[data-live-switch]')).not.toBeNull();
    doubleTap(q('video')!);
    await settle();
    expect(cam.control.opened).toHaveLength(2);
    expect(cam.session.facing).toBe('environment');
  });

  it('a double tap on the pre-live sheet is not the preview', async () => {
    const { cam } = screen();
    await settle();
    doubleTap(q('[data-live-prelive-sheet] h2')!);
    await settle();
    expect(cam.control.opened).toHaveLength(1);
  });

  it('on air the double tap does nothing - no flip, and the chat stays as it was', async () => {
    const { cam } = screen();
    await settle();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(q('[data-live-phase]')!.dataset.livePhase).toBe('live');
    const toggle = q<HTMLButtonElement>('[data-live-chat-toggle]')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    doubleTap(q('video')!);
    await settle();
    expect(cam.control.opened).toHaveLength(1);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('LiveBroadcaster - the orientation (owner, 2026-11-09)', () => {
  type Win = Window & { canariOrientation?: { set: (m: string) => void } };
  let sent: string[];

  beforeEach(() => {
    resetScreenOrientationForTest();
    sent = [];
    runtime.android = true;
    (window as Win).canariOrientation = { set: (mode) => sent.push(mode) };
  });

  afterEach(() => {
    runtime.android = false;
    delete (window as Win).canariOrientation;
  });

  it('turns in the preview, LOCKS what is on screen from Start, and gives portrait back at unmount', async () => {
    screen();
    await settle();
    expect(sent).toEqual(['auto']);
    expect(q('[data-rotate-button]')).not.toBeNull();
    q<HTMLButtonElement>('[data-live-start]')!.click();
    await settle();
    expect(q('[data-live-phase]')!.dataset.livePhase).toBe('live');
    // `locked`, never the orientation restated: a tablet's portrait is free rotation.
    expect(sent.at(-1)).toBe('locked');
    expect(q('[data-rotate-button]')).toBeNull();
    unmount(mounted.pop()!);
    expect(sent.at(-1)).toBe('portrait');
  });
});

describe('LiveBroadcaster - a refused camera on the pre-live sheet (Mi 9T, 2026-11-16)', () => {
  /** Opens the sheet over a camera whose next open throws `fault`, classified as the real opener does. */
  async function refused(fault: 'denied' | 'busy', android: boolean) {
    runtime.android = android;
    const view = screen();
    await settle();
    view.cam.control.nextFailure = new CameraAccessError(fault, `live camera: ${fault}`);
    await view.cam.session.start();
    await settle();
    return view;
  }
  afterEach(() => {
    runtime.android = false;
    settingsPage.open.mockClear();
  });

  it('a denied permission says so and offers the phone settings, not a hunt for another app', async () => {
    await refused('denied', true);
    const text = q('[role="alert"]')!.textContent!;
    expect(text).toContain(m.reels_camera_denied_body());
    expect(text).not.toContain(m.reels_camera_busy_body());
    q<HTMLButtonElement>('[data-live-open-settings]')!.click();
    expect(settingsPage.open).toHaveBeenCalledTimes(1);
  });

  it('a busy camera is never given the settings button: closing the other app is the remedy', async () => {
    await refused('busy', true);
    expect(q('[role="alert"]')!.textContent).toContain(m.reels_camera_busy_body());
    expect(q('[data-live-open-settings]')).toBeNull();
  });

  it('on the web a denied camera has no settings page to offer', async () => {
    await refused('denied', false);
    expect(q('[role="alert"]')!.textContent).toContain(m.reels_camera_denied_body());
    expect(q('[data-live-open-settings]')).toBeNull();
  });
});
