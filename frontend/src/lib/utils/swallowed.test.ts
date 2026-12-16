// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionExpiredError, SignOutInProgressError } from '$lib/stores/auth';
import { ApiRefusalError } from './apiRefusalError';
import { routineFailure, swallowed } from './swallowed';
import { TransportFailureError } from './transportFailure';

afterEach(() => vi.restoreAllMocks());

describe('swallowed', () => {
  it('warns with the tag, what was lost and the error, by default', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    swallowed('STORE', 'saving the row')(new TypeError('quota'));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(
      '[STORE] saving the row failed - swallowed TypeError: quota'
    );
  });

  it('stays on the debug console when asked to', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    swallowed('NAV', 'going to chat', 'd')('refused');
    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it('renders a non-Error rejection and truncates a long one', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    swallowed('X', 'y')('z'.repeat(500));
    expect(String(warn.mock.calls[0][0]).length).toBeLessThan(260);
  });

  describe('with routineFailure', () => {
    function lines() {
      return {
        warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
        debug: vi.spyOn(console, 'debug').mockImplementation(() => {}),
      };
    }

    it.each([
      ['no connection', new TransportFailureError(new TypeError('x'))],
      ['session ended', new SessionExpiredError()],
      ['session ended', new SignOutInProgressError('request')],
      ['refused 401', new ApiRefusalError(401, null, 'no')],
      ['refused 403', new ApiRefusalError(403, null, 'no')],
    ])('keeps %s off the warning log, as a debug line with its reason', (reason, error) => {
      const { warn, debug } = lines();
      swallowed('PINS', 'loading', 'w', routineFailure)(error);
      expect(warn).not.toHaveBeenCalled();
      expect(String(debug.mock.calls[0][0])).toContain(reason);
    });

    it('still warns for a refusal that is not routine and for a bare TypeError (a defect)', () => {
      const { warn } = lines();
      swallowed('PINS', 'loading', 'w', routineFailure)(new ApiRefusalError(500, null, 'boom'));
      swallowed('PINS', 'loading', 'w', routineFailure)(new TypeError('x is undefined'));
      expect(warn).toHaveBeenCalledTimes(2);
    });
  });
});
