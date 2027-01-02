import { beforeEach, describe, expect, it, vi } from 'vitest';

const clear = vi.fn(async () => undefined);
const runtime = { tauri: true, android: false };

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ clearAllBrowsingData: clear }),
}));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => runtime.tauri }));
vi.mock('$lib/utils/appVersion', () => ({ isAndroidTauriRuntime: () => runtime.android }));

import { clearWebViewHttpCache } from './webViewHttpCache';

beforeEach(() => {
  clear.mockClear();
  runtime.tauri = true;
  runtime.android = false;
});

describe('clearWebViewHttpCache', () => {
  it('does nothing on the web', async () => {
    runtime.tauri = false;
    await clearWebViewHttpCache(true);
    expect(clear).not.toHaveBeenCalled();
  });

  it('clears on Android for any caller, where only the cache goes', async () => {
    runtime.android = true;
    await clearWebViewHttpCache(false);
    await clearWebViewHttpCache(true);
    expect(clear).toHaveBeenCalledTimes(2);
  });

  it('clears elsewhere for a factory wipe only, since it takes every store', async () => {
    await clearWebViewHttpCache(false);
    expect(clear).not.toHaveBeenCalled();
    await clearWebViewHttpCache(true);
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
