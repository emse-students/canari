// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserStorageError,
  classifyStorageThrow,
  guardedStorage,
  guardedStorageRead,
  resetBrowserStorageReports,
} from './browserStorage';

const quota = () => new DOMException('full', 'QuotaExceededError');
const denied = () => new DOMException('blocked', 'SecurityError');

beforeEach(() => resetBrowserStorageReports());
afterEach(() => vi.restoreAllMocks());

describe('classifyStorageThrow', () => {
  it('reads the error name, never the message', () => {
    expect(classifyStorageThrow(quota())).toBe('quota');
    expect(classifyStorageThrow(denied())).toBe('unavailable');
    expect(classifyStorageThrow(new ReferenceError('localStorage is not defined'))).toBe(
      'unavailable'
    );
    expect(classifyStorageThrow(new Error('quota exceeded'))).toBe('other');
    expect(classifyStorageThrow('quota')).toBe('other');
  });

  it('types the throw and keeps the original as its cause', () => {
    const cause = quota();
    const error = new BrowserStorageError('saving', cause);
    expect(error.fault).toBe('quota');
    expect(error.cause).toBe(cause);
  });
});

describe('guardedStorage', () => {
  it('answers true and logs nothing when the operation completes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(guardedStorage('T', 'writing', 'x', () => {})).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns on the first occurrence, then on the 10th and 100th with the count, and says what the loss changes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const op = () => {
      throw quota();
    };
    for (let i = 0; i < 100; i++)
      guardedStorage('T', 'writing the beat', 'the lead may be reclaimed', op);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('(quota) - the lead may be reclaimed');
    expect(lines[1]).toContain('(quota, 10 times)');
    expect(lines[2]).toContain('(quota, 100 times)');
  });

  it('never writes the error message: a quota text can carry the storage key', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    guardedStorage('T', 'writing', 'x', () => {
      throw new DOMException(
        "Setting 'history_audit:user-123:device-456' exceeded the quota",
        'QuotaExceededError'
      );
    });
    const all = warn.mock.calls.flat().map(String).join(' ');
    expect(all).toContain('QuotaExceededError');
    expect(all).not.toContain('user-123');
    expect(all).not.toContain('device-456');
  });

  it('warns on an absent storage when the caller says its loss is a defect', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    guardedStorage(
      'T',
      'claiming',
      'x',
      () => {
        throw denied();
      },
      'w'
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps an absent storage on the debug console: expected, not a loss', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    expect(
      guardedStorage('T', 'reading', 'nothing', () => {
        throw denied();
      })
    ).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it('warns on an unclassified throw', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    guardedStorage('T', 'writing', 'x', () => {
      throw new Error('boom');
    });
    expect(String(warn.mock.calls[0][0])).toContain('(other)');
  });
});

describe('guardedStorageRead', () => {
  it('answers what the read returned, and logs nothing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(guardedStorageRead('T', 'reading', 'x', () => 'stored', null)).toBe('stored');
    expect(warn).not.toHaveBeenCalled();
  });

  it('answers the fallback and warns once per cause when the read throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const op = (): string => {
      throw new Error('boom');
    };
    expect(guardedStorageRead('T', 'reading the mark', 'taken as absent', op, 'none')).toBe('none');
    expect(guardedStorageRead('T', 'reading the mark', 'taken as absent', op, 'none')).toBe('none');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('(other) - taken as absent');
  });

  it('keeps a blocked storage at debug, and a warn when the caller says the loss is a defect', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const op = (): boolean => {
      throw denied();
    };
    expect(guardedStorageRead('T', 'reading a', 'x', op, false)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
    guardedStorageRead('T', 'reading b', 'x', op, false, 'w');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
