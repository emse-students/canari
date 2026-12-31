// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invokeNative } from '$lib/utils/tauriInvoke';

describe('invokeNative', () => {
  afterEach(() => {
    delete window.__TAURI_INTERNALS__;
  });

  it('forwards the command and its arguments to the runtime bridge', async () => {
    const bridge = vi.fn(async () => 7);
    window.__TAURI_INTERNALS__ = { invoke: bridge };
    await expect(invokeNative<number>('mls_state_size', { userId: 'u' })).resolves.toBe(7);
    expect(bridge).toHaveBeenCalledWith('mls_state_size', { userId: 'u' });
  });

  it('refuses loudly outside a Tauri runtime instead of resolving', async () => {
    await expect(invokeNative('mls_state_size')).rejects.toThrow(/not available/);
  });
});
