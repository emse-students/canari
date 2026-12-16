// @vitest-environment happy-dom
/** A photo dropped on the logo cropper is taken like a picked one; a non-image is ignored like it. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import SquareImageCropper from './SquareImageCropper.svelte';
import { dropFiles } from '../../../test/dropFiles';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render() {
  URL.createObjectURL = vi.fn(() => 'blob:logo');
  URL.revokeObjectURL = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(SquareImageCropper, { target, props: { onExport: vi.fn() } });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('SquareImageCropper - the drop zone', () => {
  it('opens the cropper on a dropped image', () => {
    const target = render();
    dropFiles(target.firstElementChild!, [new File(['x'], 'logo.png', { type: 'image/png' })]);
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(target.textContent).toContain('logo.png');
  });

  it('ignores a dropped file that is not an image', () => {
    const target = render();
    dropFiles(target.firstElementChild!, [new File(['x'], 'a.pdf', { type: 'application/pdf' })]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
