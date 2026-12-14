import { describe, expect, it } from 'vitest';
import { nativePick } from './nativePickState.svelte';

describe('nativePick', () => {
  it('goes waiting, preparing with a fraction, then idle', () => {
    nativePick.begin();
    expect(nativePick.phase).toBe('waiting');
    const run = nativePick.startPreparing();
    run.onProgress(0.4);
    expect(nativePick.phase).toBe('preparing');
    expect(nativePick.fraction).toBe(0.4);
    nativePick.end();
    expect(nativePick.phase).toBe('idle');
    expect(nativePick.fraction).toBe(0);
  });

  it('cancel aborts the run, and a late frame of it does not redraw', () => {
    nativePick.begin();
    const run = nativePick.startPreparing();
    nativePick.cancel();
    expect(run.signal.aborted).toBe(true);
    run.onProgress(0.9);
    expect(nativePick.fraction).toBe(0);
    nativePick.end();
  });
});
