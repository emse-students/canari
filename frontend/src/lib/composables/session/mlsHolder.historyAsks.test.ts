// @vitest-environment happy-dom
import type { IMlsService } from '$lib/mls-client';
import { createMlsHolder } from './mlsHolder';
import {
  forgetHistoryAsks,
  noteJoinSolicited,
  startHistoryAskSession,
} from '$lib/utils/chat/historyAddressing';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * THE SESSION'S HISTORY ASKS END WITH ITS MLS CLIENT (review of #4454): the durable ask records are
 * written through from a list read at the session's start, so a session whose client was let go - a
 * sign-out, a revoked device, a failed login - must write nothing back over the keys a wipe removed.
 */
function holder() {
  return createMlsHolder(
    () => ({ destroy: vi.fn() }) as unknown as IMlsService,
    async () => {}
  );
}

describe('createMlsHolder - the history asks end with the client', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => forgetHistoryAsks());

  it.each([
    ['a reset (a revoked device, a failed login)', (h: ReturnType<typeof holder>) => h.reset()],
    [
      'a retirement (a sign-out)',
      (h: ReturnType<typeof holder>) => void h.retire(Promise.resolve()),
    ],
  ])('%s unbinds the durable records at once', (_what, end) => {
    const h = holder();
    h.ensure();
    startHistoryAskSession('ann', () => 'ann-laptop');

    end(h);
    noteJoinSolicited('g1', 'bob', 1);

    expect(localStorage.getItem(ACCOUNT_KEY.historyJoinAsks('ann'))).toBeNull();
  });

  it('a reset scoped to a client that is no longer current leaves the next session bound', () => {
    const h = holder();
    const stale = h.ensure();
    h.reset();
    h.ensure();
    startHistoryAskSession('ann', () => 'ann-laptop');

    h.reset(stale);
    noteJoinSolicited('g1', 'bob', 1);

    expect(localStorage.getItem(ACCOUNT_KEY.historyJoinAsks('ann'))).toContain('ann-laptop');
  });
});
