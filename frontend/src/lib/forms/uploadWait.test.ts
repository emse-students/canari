import { describe, it, expect } from 'vitest';
import { errorShownWhileUploading } from './uploadWait';

describe('errorShownWhileUploading', () => {
  it('says the wait only while a refused send has an upload still in flight', () => {
    expect(errorShownWhileUploading(true, 1, 'wait', '')).toBe('wait');
    expect(errorShownWhileUploading(true, 0, 'wait', '')).toBe('');
    expect(errorShownWhileUploading(false, 2, 'wait', 'other')).toBe('other');
  });
});
