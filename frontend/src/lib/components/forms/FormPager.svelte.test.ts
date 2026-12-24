// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import FormPager from './FormPager.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function draw(props: { index: number; count: number }) {
  const onPrevious = vi.fn();
  const onNext = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(FormPager, { target, props: { ...props, onPrevious, onNext } });
  mounted.push(() => unmount(instance));
  flushSync();
  return { target, onPrevious, onNext };
}

describe('FormPager', () => {
  it('draws nothing for a one-page form', () => {
    const { target } = draw({ index: 0, count: 1 });
    expect(target.querySelector('[data-testid="form-pager"]')).toBeNull();
  });

  it('the first page offers only the way on, the last only the way back', () => {
    const first = draw({ index: 0, count: 3 });
    expect(first.target.querySelector('[data-testid="form-pager-previous"]')).toBeNull();
    first.target.querySelector<HTMLButtonElement>('[data-testid="form-pager-next"]')!.click();
    expect(first.onNext).toHaveBeenCalledTimes(1);
    const last = draw({ index: 2, count: 3 });
    expect(last.target.querySelector('[data-testid="form-pager-next"]')).toBeNull();
    last.target.querySelector<HTMLButtonElement>('[data-testid="form-pager-previous"]')!.click();
    expect(last.onPrevious).toHaveBeenCalledTimes(1);
  });

  it('says where the reader stands', () => {
    const { target } = draw({ index: 1, count: 3 });
    expect(target.querySelector('[data-testid="form-pager-progress"]')?.textContent).toMatch(
      /2.*3/
    );
  });
});
