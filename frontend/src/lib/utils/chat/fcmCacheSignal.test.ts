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

import { appendLog } from '$lib/utils/sessionLog';
import {
  NATIVE_FCM_CACHE_EVENT,
  createFcmCacheTaker,
  listenForNativeFcmCache,
} from './fcmCacheSignal';

/**
 * A page whose take behaves as `flushFcmCache` does: it asks `attempt` first, and counts only the
 * takes that RUN. `resume()` is the return's `fcm` step, which asks the same way.
 */
function page(state: { onScreen: boolean; catchingUp: boolean }) {
  const ran: string[] = [];
  const flush = (reason: string) => {
    if (taker.attempt(reason)) ran.push(reason);
  };
  const taker = createFcmCacheTaker({
    onScreen: () => state.onScreen,
    catchingUp: () => state.catchingUp,
    take: flush,
  });
  return { taker, ran, resume: () => flush('the return to the front') };
}

describe('createFcmCacheTaker', () => {
  it('takes at once on a signal while on screen and outside a drain', () => {
    const { taker, ran } = page({ onScreen: true, catchingUp: false });
    taker.signal();
    expect(ran).toHaveLength(1);
    expect(taker.owed).toBe(false);
  });

  it('owes a signal refused by a catch-up, and pays it once at the drain end', () => {
    const state = { onScreen: true, catchingUp: true };
    const { taker, ran } = page(state);
    taker.signal();
    taker.signal();
    expect(ran).toHaveLength(0);
    expect(taker.owed).toBe(true);
    state.catchingUp = false;
    taker.catchupEnded();
    expect(ran).toHaveLength(1);
    // A second end takes nothing: the owed take was paid.
    taker.catchupEnded();
    expect(ran).toHaveLength(1);
  });

  it('takes nothing at the end of a drain nothing was refused by', () => {
    const { taker, ran } = page({ onScreen: true, catchingUp: false });
    taker.catchupEnded();
    expect(ran).toHaveLength(0);
  });

  it('leaves a signal off screen to the return, which takes it', () => {
    const state = { onScreen: false, catchingUp: false };
    const { taker, ran, resume } = page(state);
    taker.signal();
    expect(ran).toHaveLength(0);
    state.onScreen = true;
    resume();
    expect(ran).toEqual(['the return to the front']);
  });

  it('a return refused by a running drain is owed, and the drain end takes it exactly once (M1)', () => {
    // A cold-start drain runs; the user leaves; an entry is written off screen; the user returns
    // while the drain still runs, so the resume's take is refused.
    const state = { onScreen: false, catchingUp: true };
    const { taker, ran, resume } = page(state);
    taker.signal();
    state.onScreen = true;
    resume();
    expect(ran).toHaveLength(0);
    expect(taker.owed).toBe(true);
    state.catchingUp = false;
    taker.catchupEnded();
    expect(ran).toEqual(['a catch-up ended with a take owed']);
    taker.catchupEnded();
    expect(ran).toHaveLength(1);
  });

  // The reading's step 2 (a return mid catch-up), provoked: the line the bench would grep, and the
  // payment whose reason ChatBackgroundService logs as "<reason> - taking the cache".
  it('says the refusal in the line a reading looks for, then pays with the reason it names', () => {
    vi.mocked(appendLog).mockClear();
    const state = { onScreen: true, catchingUp: true };
    const { taker, ran, resume } = page(state);
    resume();
    expect(appendLog).toHaveBeenCalledWith(
      '[FCM_CACHE] the return to the front - refused during a catch-up, owed to its end'
    );
    state.catchingUp = false;
    taker.catchupEnded();
    expect(ran).toEqual(['a catch-up ended with a take owed']);
  });

  it('a drain ending off screen keeps the take owed, and the return pays it', () => {
    const state = { onScreen: true, catchingUp: true };
    const { taker, ran, resume } = page(state);
    taker.signal();
    state.onScreen = false;
    state.catchingUp = false;
    taker.catchupEnded();
    expect(ran).toHaveLength(0);
    expect(taker.owed).toBe(true);
    state.onScreen = true;
    resume();
    expect(ran).toHaveLength(1);
    expect(taker.owed).toBe(false);
  });
});

describe('the five-second timer is gone', () => {
  it('the page runs no periodic take: the cache is taken on the signal, the return and the login', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(
      resolve(here, '../../components/layout/ChatBackgroundService.svelte'),
      'utf8'
    );
    // A timer whose body touches the push cache would be the periodic take again.
    expect(source).not.toMatch(/setInterval\([^;]*fcm/i);
    expect(source).not.toContain('take_fcm_cache');
    // The page's callers of the take: the gate's (the signal) and the return's step.
    expect(source.match(/(?:void|await) flushFcmCache\(/g)).toHaveLength(2);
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
