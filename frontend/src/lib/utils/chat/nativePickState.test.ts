import { describe, expect, it } from 'vitest';
import { nativePick } from './nativePickState.svelte';

describe('nativePick', () => {
  it('goes waiting, preparing with a fraction, then idle', () => {
    const flow = nativePick.begin();
    expect(nativePick.phase).toBe('waiting');
    const run = flow.startPreparing();
    run.onProgress(0.4);
    expect(nativePick.phase).toBe('preparing');
    expect(nativePick.fraction).toBe(0.4);
    flow.end();
    expect(nativePick.phase).toBe('idle');
    expect(nativePick.fraction).toBe(0);
  });

  it('cancel aborts the run, and a late frame of it does not redraw', () => {
    const flow = nativePick.begin();
    const run = flow.startPreparing();
    nativePick.cancel();
    expect(run.signal.aborted).toBe(true);
    run.onProgress(0.9);
    expect(nativePick.fraction).toBe(0);
    flow.end();
  });

  it('overlapping flows never clobber each other: the older ending leaves the newer drawn', () => {
    const picker = nativePick.begin();
    const pickerRun = picker.startPreparing();
    const share = nativePick.begin();
    expect(nativePick.phase).toBe('waiting');
    // The older flow finishes first: the share's line must stay.
    picker.end();
    expect(nativePick.phase).toBe('waiting');
    const shareRun = share.startPreparing();
    shareRun.onProgress(0.5);
    pickerRun.onProgress(0.9);
    expect(nativePick.fraction).toBe(0.5);
    // Cancel reaches the flow that is shown, not the ended one.
    nativePick.cancel();
    expect(shareRun.signal.aborted).toBe(true);
    expect(pickerRun.signal.aborted).toBe(false);
    share.end();
    expect(nativePick.phase).toBe('idle');
  });

  it('ending a flow twice is harmless', () => {
    const a = nativePick.begin();
    const b = nativePick.begin();
    a.end();
    a.end();
    expect(nativePick.phase).toBe('waiting');
    b.end();
    expect(nativePick.phase).toBe('idle');
  });
});
