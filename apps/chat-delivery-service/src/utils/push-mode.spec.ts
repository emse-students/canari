/// <reference types="jest" />

import { REACTION_NOTICE_WAKE_VERSION, parseWakeVersion } from './push-mode';

/** The capability a registration declares (`push_token.wakeVersion`, migration 046). */
describe('parseWakeVersion', () => {
  it('reads a declared version as it is', () => {
    expect(parseWakeVersion({ wakeVersion: 0 })).toEqual({ version: 0, malformed: false });
    expect(parseWakeVersion({ wakeVersion: 2 })).toEqual({ version: 2, malformed: false });
    expect(parseWakeVersion({ wakeVersion: 3 })).toEqual({ version: 3, malformed: false });
  });

  it('stores a newer binary at the highest version this server serves - versions are cumulative', () => {
    expect(parseWakeVersion({ wakeVersion: 9 })).toEqual({
      version: REACTION_NOTICE_WAKE_VERSION,
      malformed: false,
    });
  });

  it('reads silence as 0, and no longer reads the step-1 `wake: true` (below the 1.12.0 floor)', () => {
    expect(parseWakeVersion({})).toEqual({ version: 0, malformed: false });
    expect(parseWakeVersion({ wake: true } as object)).toEqual({
      version: 0,
      malformed: false,
    });
  });

  it('reads an unreadable version as 0 and says so', () => {
    for (const wakeVersion of ['2', 1.5, -1, null]) {
      expect(parseWakeVersion({ wakeVersion })).toEqual({
        version: 0,
        malformed: true,
      });
    }
  });
});
