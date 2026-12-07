// @vitest-environment happy-dom
/** `downloadDecryptedFile`: only a PHOTO goes through the portable conversion, and a failure saves nothing. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toPortablePicture = vi.fn();
const showToast = vi.fn();

vi.mock('./portablePicture', () => ({
  toPortablePicture: (...args: unknown[]) => toPortablePicture(...args),
}));
vi.mock('$lib/stores/toast.svelte', () => ({
  showToast: (...args: unknown[]) => showToast(...args),
}));

import { downloadDecryptedFile } from './fileDownload';

describe('downloadDecryptedFile photo option', () => {
  let anchorName: string | null;
  beforeEach(() => {
    toPortablePicture.mockReset();
    showToast.mockReset();
    anchorName = null;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      anchorName = this.download;
    });
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
  });

  it('saves the converted photo under the converted name', async () => {
    toPortablePicture.mockResolvedValue({
      blob: new Blob([new Uint8Array([1])]),
      fileName: 'a.jpg',
    });
    await downloadDecryptedFile(new Blob([new Uint8Array([2])]), 'a.webp', { photo: true });
    expect(toPortablePicture).toHaveBeenCalledTimes(1);
    expect(anchorName).toBe('a.jpg');
  });

  it('never converts a file that is not a photo', async () => {
    await downloadDecryptedFile(new Blob([new Uint8Array([2])]), 'scan.webp');
    expect(toPortablePicture).not.toHaveBeenCalled();
    expect(anchorName).toBe('scan.webp');
  });

  it('saves nothing and says so when the conversion fails', async () => {
    toPortablePicture.mockRejectedValue(new Error('undecodable'));
    await downloadDecryptedFile(new Blob([new Uint8Array([2])]), 'a.webp', { photo: true });
    expect(anchorName).toBeNull();
    expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error');
  });
});
