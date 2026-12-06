// @vitest-environment happy-dom
/**
 * The page's half of the native push-cache signal (`fcmCacheSignal.ts`): the take runs on the
 * native side's word, is owed across a catch-up drain, and is left to the return off screen. No
 * clock is involved, so none is faked.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));

import {
  NATIVE_FCM_CACHE_EVENT,
  createFcmCacheTaker,
  listenForNativeFcmCache,
} from './fcmCacheSignal';

function gate(state: { onScreen: boolean; catchingUp: boolean }) {
  const takes: string[] = [];
  const taker = createFcmCacheTaker({
    onScreen: () => state.onScreen,
    catchingUp: () => state.catchingUp,
    take: (reason) => takes.push(reason),
  });
  return { taker, takes };
}

describe('createFcmCacheTaker', () => {
  it('takes at once on a signal while on screen and outside a drain', () => {
    const { taker, takes } = gate({ onScreen: true, catchingUp: false });
    taker.signal();
    expect(takes).toHaveLength(1);
    expect(taker.owed).toBe(false);
  });

  it('owes the take to the end of a catch-up drain, and takes it once then', () => {
    const state = { onScreen: true, catchingUp: true };
    const { taker, takes } = gate(state);
    taker.signal();
    taker.signal();
    expect(takes).toHaveLength(0);
    expect(taker.owed).toBe(true);
    state.catchingUp = false;
    taker.catchupEnded();
    expect(takes).toHaveLength(1);
    // A second end takes nothing: the owed take was paid.
    taker.catchupEnded();
    expect(takes).toHaveLength(1);
  });

  it('takes nothing at the end of a drain no signal reached', () => {
    const { taker, takes } = gate({ onScreen: true, catchingUp: false });
    taker.catchupEnded();
    expect(takes).toHaveLength(0);
  });

  it('leaves a signal off screen to the return, and clears a take owed to a drain', () => {
    const state = { onScreen: true, catchingUp: true };
    const { taker, takes } = gate(state);
    taker.signal();
    expect(taker.owed).toBe(true);
    state.onScreen = false;
    taker.signal();
    expect(taker.owed).toBe(false);
    state.catchingUp = false;
    taker.catchupEnded();
    expect(takes).toHaveLength(0);
  });

  it('a drain ending off screen leaves the owed take to the return', () => {
    const state = { onScreen: true, catchingUp: true };
    const { taker, takes } = gate(state);
    taker.signal();
    state.onScreen = false;
    state.catchingUp = false;
    taker.catchupEnded();
    expect(takes).toHaveLength(0);
    expect(taker.owed).toBe(false);
  });
});

describe('listenForNativeFcmCache', () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  it('calls back on each native event, and not after the unsubscribe', () => {
    const onWritten = vi.fn();
    stop = listenForNativeFcmCache(onWritten);
    window.dispatchEvent(new CustomEvent(NATIVE_FCM_CACHE_EVENT));
    window.dispatchEvent(new CustomEvent(NATIVE_FCM_CACHE_EVENT));
    expect(onWritten).toHaveBeenCalledTimes(2);
    stop();
    stop = null;
    window.dispatchEvent(new CustomEvent(NATIVE_FCM_CACHE_EVENT));
    expect(onWritten).toHaveBeenCalledTimes(2);
  });

  it('is the event both native writers dispatch after the write', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const kotlin = readFileSync(
      resolve(
        here,
        '../../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
      ),
      'utf8'
    );
    const ios = readFileSync(
      resolve(here, '../../../../src-tauri/gen/apple/Sources/canari/canari_push.mm'),
      'utf8'
    );
    expect(kotlin).toContain(`FCM_CACHE_EVENT = "${NATIVE_FCM_CACHE_EVENT}"`);
    expect(kotlin).toContain('MainActivity.tellPage(FCM_CACHE_EVENT)');
    expect(ios).toContain(`kFcmCacheEvent = @"${NATIVE_FCM_CACHE_EVENT}"`);
    expect(ios).toContain('CanariTellPage(kFcmCacheEvent');
  });
});
