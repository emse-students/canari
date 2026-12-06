// @vitest-environment happy-dom
// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

import {
  noteUnackedFrame,
  refusedBacklogIsQueued,
  resetUnackedFrames,
  takeGroupsAwaiting,
} from '$lib/mls-client/messagePipeline/unackedFrames';
import type { ChatSessionCallbacks, SessionContext } from './sessionTypes';

/**
 * THE FRAMES LEFT UNACKNOWLEDGED BELONG TO THE ACCOUNT THAT LEAVES - on EVERY way out it takes.
 *
 * The work list (`unackedFrames.ts`) is module state, so it outlives the MLS client: kept past a
 * sign-out, the next account signing in on the same tab inherited it - its seeding and its gap
 * healer read another account's refused backlog. Asserted on the real `endSessionImpl` and
 * `tearDownLiveSession`, over every exit: a sign-out with no live session (behind the PIN gate, after
 * an expiry, during a login), a live one, a revoked device's teardown - and the one exit that keeps
 * it, a lost session, whose next client is the same account's.
 */

const { endSessionImpl, tearDownLiveSession } = await import('./sessionAuth');

/**
 * A context or callback set that answers every call with another such stub: the teardown touches
 * dozens of members, none of which this test is about. `then` stays undefined so an await of one
 * settles at once, and the few members whose answer is read are given explicitly.
 */
function stub<T>(overrides: Record<string, unknown> = {}): T {
  const make = (): unknown =>
    new Proxy(function () {}, {
      get: (_t, key) => (key === 'then' ? undefined : make()),
      apply: () => make(),
    });
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key as string] : make()),
  }) as T;
}

/** The context of a session in the state `loggedIn` names; promises where the callers chain one. */
function ctxWith(loggedIn: boolean): SessionContext {
  return stub<SessionContext>({
    isLoggedIn: () => loggedIn,
    getUserId: () => 'user-a',
    retireMls: vi.fn(async () => {}),
  });
}

const cb = () => stub<ChatSessionCallbacks>({ log: vi.fn() });

/** A frame of account A's group refused for lack of a row: on the work list and the backlog. */
function leaveAFrameBehind() {
  noteUnackedFrame('group-of-a', 'absent-conversation');
  expect(refusedBacklogIsQueued('group-of-a')).toBe(true);
}

describe('the unacknowledged-frame work list leaves with the account', () => {
  beforeEach(() => {
    resetUnackedFrames();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('is dropped by a sign-out with no live session (PIN gate, expiry, a login in flight)', () => {
    leaveAFrameBehind();

    endSessionImpl(ctxWith(false), cb());

    expect(refusedBacklogIsQueued('group-of-a')).toBe(false);
    expect(takeGroupsAwaiting('absent-conversation')).toEqual([]);
  });

  it('is dropped by a sign-out of a live session', () => {
    leaveAFrameBehind();

    endSessionImpl(ctxWith(true), cb());

    expect(refusedBacklogIsQueued('group-of-a')).toBe(false);
  });

  it("is dropped by a revoked device's teardown, which may run with no live session", () => {
    leaveAFrameBehind();

    void tearDownLiveSession(ctxWith(false), cb(), 'revoked');

    expect(refusedBacklogIsQueued('group-of-a')).toBe(false);
    expect(takeGroupsAwaiting('absent-conversation')).toEqual([]);
  });

  it("is KEPT by a lost session's teardown - the same account's next client re-fetches it", () => {
    leaveAFrameBehind();

    void tearDownLiveSession(ctxWith(true), cb(), 'lost');

    expect(refusedBacklogIsQueued('group-of-a')).toBe(true);
    expect(takeGroupsAwaiting('absent-conversation')).toEqual(['group-of-a']);
  });
});
