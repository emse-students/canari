// @vitest-environment happy-dom
/** The error sound lives in `showToast`, the one place every action's failure speaks through. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('$lib/utils/appSound', () => ({ playErrorSoundForUserAction: h.error }));

import { showToast } from './toast.svelte';

describe('showToast and the error sound', () => {
  beforeEach(() => h.error.mockClear());

  it('asks for the error sound on an error toast, once', () => {
    showToast('boom');
    showToast('boom too', 'error');
    expect(h.error).toHaveBeenCalledTimes(2);
  });

  it('stays silent for an info or a warning toast', () => {
    showToast('saved', 'info');
    showToast('careful', 'warning');
    expect(h.error).not.toHaveBeenCalled();
  });
});
