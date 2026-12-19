import { describe, it, expect, vi } from 'vitest';
import { errorShownWhileUploading, setUploadBusy } from './uploadWait';

describe('errorShownWhileUploading', () => {
  it('says the wait only while a refused send has an upload still in flight', () => {
    expect(errorShownWhileUploading(true, 1, 'wait', '')).toBe('wait');
    expect(errorShownWhileUploading(true, 0, 'wait', '')).toBe('');
    expect(errorShownWhileUploading(false, 2, 'wait', 'other')).toBe('other');
  });
});

describe('setUploadBusy', () => {
  it('calls onIdle only when the last upload settles, so a later upload does not revive a refusal', () => {
    const set = new Set<string>();
    const idle = vi.fn();
    setUploadBusy(set, 'a', true, idle);
    setUploadBusy(set, 'b', true, idle);
    setUploadBusy(set, 'a', false, idle);
    expect(idle).not.toHaveBeenCalled();
    setUploadBusy(set, 'b', false, idle);
    expect(idle).toHaveBeenCalledTimes(1);
  });

  it('a refusal flag dropped at idle stays dropped when a new upload starts', () => {
    const set = new Set<string>();
    let refused = true;
    setUploadBusy(set, 'a', true, () => (refused = false));
    expect(refused).toBe(true); // the batch is still travelling
    setUploadBusy(set, 'a', false, () => (refused = false));
    setUploadBusy(set, 'a', true, () => (refused = false));
    expect(errorShownWhileUploading(refused, set.size, 'wait', '')).toBe('');
  });
});
