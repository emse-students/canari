// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ native: false, goto: vi.fn(async () => {}) }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => h.native }));
vi.mock('$lib/navigation/gotoAppPath', () => ({ gotoAppPath: h.goto }));

import { formViewHrefFrom, openFormView } from './openFormView';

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

  it('carries the page it was opened from as the fill page redirect, so Back returns there', () => {
    h.native = true;
    openFormView('/forms/f1?preview=1', '/forms');
    expect(h.goto).toHaveBeenCalledWith('/forms/f1?preview=1&redirect=%2Fforms');
    openFormView('/forms/f1', '/menu?tab=forms');
    expect(h.goto).toHaveBeenLastCalledWith('/forms/f1?redirect=%2Fmenu%3Ftab%3Dforms');
    expect(formViewHrefFrom('/forms/f1', '/forms/f1/edit')).toBe(
      '/forms/f1?redirect=%2Fforms%2Ff1%2Fedit'
    );
  });

  it('opens a new tab on the web', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    openFormView('/forms/f1');
    expect(open).toHaveBeenCalledWith('/forms/f1', '_blank', 'noopener');
    expect(h.goto).not.toHaveBeenCalled();
  });
});
