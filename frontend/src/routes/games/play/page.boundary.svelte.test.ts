// @vitest-environment happy-dom
/** A RENDER ERROR IN THE BOARD IS LOGGED AND ANSWERED, NEVER A SILENT WHITE PAGE (owner, 2026-12-25). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

vi.mock('$lib/components/settings/MinesweeperModal.svelte', async () => ({
  default: (await import('../../../test/ThrowingBoard.test-helper.svelte')).default,
}));

import Page from './+page.svelte';

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) unmount(app, { outro: false });
  app = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('/games/play boundary', () => {
  it('logs the crash at error and shows a reload button', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    app = mount(Page, { target: document.body });
    flushSync();
    await tick();
    expect(
      error.mock.calls.some((c) => String(c[0]).includes('[minesweeper] the board crashed'))
    ).toBe(true);
    expect(document.querySelector('button')).not.toBeNull();
  });
});
