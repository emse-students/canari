import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionExpiredError, SignOutInProgressError } from '$lib/stores/auth';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { reportTokenReadFailure } from './tokenReadFailure';

afterEach(() => vi.restoreAllMocks());

describe('reportTokenReadFailure', () => {
  it.each([
    ['a transport failure', () => new TransportFailureError('offline')],
    ['an expired session', () => new SessionExpiredError()],
    ['a sign-out under way', () => new SignOutInProgressError('request')],
  ])('says one log line and no error for %s', (_n, make) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    reportTokenReadFailure(make());
    expect(error).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('still accuses at error for any other failure', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportTokenReadFailure(new RangeError('a defect'));
    expect(error).toHaveBeenCalledTimes(1);
  });
});
