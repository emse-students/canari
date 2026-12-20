// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_NOW_MS } from './clock';
import { DEMO_USER } from './fixtures/people';
import { seedDemoSession } from './session';
import { resetServerClockForTests, serverTimeSeen } from '$lib/utils/chat/serverClock';
import { serverMarkCeiling } from '$lib/utils/chat/readState';

describe('the demo session states a server time', () => {
  beforeEach(() => {
    localStorage.clear();
    resetServerClockForTests();
  });

  it('has the server say the demo instant, so a read mark can move', () => {
    expect(serverTimeSeen(DEMO_USER.id)).toBe(0);
    seedDemoSession();
    expect(serverTimeSeen(DEMO_USER.id)).toBe(DEMO_NOW_MS);
    // The effect: a dated row at the demo instant is markable. At 0 nothing moves, the badge only
    // clears in memory and a restore still running puts it back (visual diff, "chat-open did not draw").
    expect(
      serverMarkCeiling([{ serverTimestamp: DEMO_NOW_MS - 60_000 }], serverTimeSeen(DEMO_USER.id))
    ).toBe(DEMO_NOW_MS - 60_000);
  });
});
