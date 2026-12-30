// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REDUCE_TRANSPARENCY_EVENT,
  REDUCE_TRANSPARENCY_GLOBAL,
  parseReduceTransparency,
} from './backdropStore.svelte';

describe('parseReduceTransparency', () => {
  it('takes a real boolean and nothing else', () => {
    expect(parseReduceTransparency({ enabled: true })).toBe(true);
    expect(parseReduceTransparency({ enabled: false })).toBe(false);
    expect(parseReduceTransparency({ enabled: 'true' })).toBeNull();
    expect(parseReduceTransparency({ enabled: 1 })).toBeNull();
    expect(parseReduceTransparency({})).toBeNull();
    expect(parseReduceTransparency(null)).toBeNull();
    expect(parseReduceTransparency(true)).toBeNull();
  });
});

describe('the native Reduce Transparency option and the backdrop', () => {
  const detaches: (() => void)[] = [];
  afterEach(() => detaches.splice(0).forEach((d) => d()));
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    delete (window as unknown as Record<string, unknown>)[REDUCE_TRANSPARENCY_GLOBAL];
  });

  async function fresh() {
    return import('./backdropStore.svelte');
  }
  const send = (detail: unknown) =>
    window.dispatchEvent(new CustomEvent(REDUCE_TRANSPARENCY_EVENT, { detail }));

  it('draws the backdrop until the shell says Reduce Transparency is on, then drops it', async () => {
    const { attachNativeReducedTransparency, backdropState } = await fresh();
    const detach = attachNativeReducedTransparency(window);
    expect(backdropState.active).toBe(true);
    send({ enabled: true });
    expect(backdropState.active).toBe(false);
    send({ enabled: false });
    expect(backdropState.active).toBe(true);
    detach();
  });

  it('takes the value the shell left on the window before the page attached', async () => {
    (window as unknown as Record<string, unknown>)[REDUCE_TRANSPARENCY_GLOBAL] = true;
    const { attachNativeReducedTransparency, backdropState } = await fresh();
    detaches.push(attachNativeReducedTransparency(window));
    expect(backdropState.active).toBe(false);
  });

  it('ignores a malformed event and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { attachNativeReducedTransparency, backdropState } = await fresh();
    detaches.push(attachNativeReducedTransparency(window));
    send({ enabled: false });
    expect(backdropState.active).toBe(true);
    send({ enabled: 'no' });
    expect(backdropState.active).toBe(true);
    send({ enabled: true });
    send({ enabled: 'no' });
    expect(backdropState.active).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('stops listening once detached', async () => {
    const { attachNativeReducedTransparency, backdropState } = await fresh();
    attachNativeReducedTransparency(window)();
    send({ enabled: true });
    expect(backdropState.active).toBe(true);
  });

  it('honours the CSS prefers-reduced-transparency query where the engine has it', async () => {
    const listeners: ((e: { matches: boolean }) => void)[] = [];
    vi.stubGlobal(
      'matchMedia',
      (q: string) =>
        ({
          matches: q.includes('reduced-transparency'),
          addEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.push(l),
        }) as unknown as MediaQueryList
    );
    const { attachBackdropQueries, backdropState } = await fresh();
    attachBackdropQueries();
    expect(backdropState.active).toBe(false);
    vi.unstubAllGlobals();
  });
});
