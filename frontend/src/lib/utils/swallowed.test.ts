// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { swallowed } from './swallowed';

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
});
