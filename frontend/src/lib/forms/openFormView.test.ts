// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ native: false, goto: vi.fn(async () => {}) }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => h.native }));
vi.mock('$lib/navigation/gotoAppPath', () => ({ gotoAppPath: h.goto }));

import { openFormView } from './openFormView';

describe('openFormView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    h.goto.mockClear();
    h.native = false;
  });

  it('navigates in place in the native shell and opens no window', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    h.native = true;
    openFormView('/forms/f1?preview=1');
    expect(h.goto).toHaveBeenCalledWith('/forms/f1?preview=1');
    expect(open).not.toHaveBeenCalled();
  });

  it('opens a new tab on the web', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    openFormView('/forms/f1');
    expect(open).toHaveBeenCalledWith('/forms/f1', '_blank', 'noopener');
    expect(h.goto).not.toHaveBeenCalled();
  });
});
