// @vitest-environment happy-dom
/**
 * THE OWED DECLARATIONS (owner review, 2026-12-16): written before they are sent, cleared when settled, validated on
 * read like the tutorial progress, and bounded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_OWED_DECLARES, loadOwedDeclares, oweDeclare, settleDeclare } from './owedDeclares';
import { OWED_DECLARES_KEY } from './settings';

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('owed declarations', () => {
  it('keeps one entry per event and challenge, and clears it when settled', () => {
    oweDeclare({ event: 'tutorial_done' });
    oweDeclare({ event: 'tutorial_done' });
    oweDeclare({ event: 'loss_note', challengeId: 'c1' });
    expect(loadOwedDeclares()).toHaveLength(2);
    settleDeclare({ event: 'tutorial_done' });
    expect(loadOwedDeclares()).toEqual([{ event: 'loss_note', challengeId: 'c1' }]);
    settleDeclare({ event: 'loss_note', challengeId: 'c1' });
    expect(localStorage.getItem(OWED_DECLARES_KEY)).toBeNull();
  });

  it('reads a stored value that is not what we wrote as none, and says so', () => {
    const warn = vi.mocked(console.warn);
    localStorage.setItem(OWED_DECLARES_KEY, '{not json');
    expect(loadOwedDeclares()).toEqual([]);
    localStorage.setItem(OWED_DECLARES_KEY, '{"a":1}');
    expect(loadOwedDeclares()).toEqual([]);
    localStorage.setItem(OWED_DECLARES_KEY, '[{"event":3},{"event":"og"}]');
    expect(loadOwedDeclares()).toEqual([{ event: 'og', challengeId: undefined }]);
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('is bounded: the oldest falls off, logged', () => {
    for (let i = 0; i < MAX_OWED_DECLARES + 2; i++)
      oweDeclare({ event: 'loss_note', challengeId: `c${i}` });
    const list = loadOwedDeclares();
    expect(list).toHaveLength(MAX_OWED_DECLARES);
    expect(list[0].challengeId).toBe('c2');
    expect(console.warn).toHaveBeenCalled();
  });
});
