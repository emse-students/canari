// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserStorageError,
  classifyStorageThrow,
  guardedStorage,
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

  it('warns on a full origin, once per cause, and says what the loss changes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const op = () => {
      throw quota();
    };
    expect(guardedStorage('T', 'writing the beat', 'the lead may be reclaimed', op)).toBe(false);
    expect(guardedStorage('T', 'writing the beat', 'the lead may be reclaimed', op)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('(quota) - the lead may be reclaimed');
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
