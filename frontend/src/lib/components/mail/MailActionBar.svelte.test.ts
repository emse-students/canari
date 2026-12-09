// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MailActionBar from './MailActionBar.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function bar(busy: boolean, onAction = vi.fn()): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailActionBar, {
    target,
    props: {
      mode: 'selection',
      count: 450,
      anyUnread: true,
      canArchive: true,
      busy,
      onToggleAll: () => {},
      onBack: () => {},
      onAction,
      onMore: () => {},
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('MailActionBar during a batched run', () => {
  it('every action and the select-all toggle are disabled while the run goes', () => {
    const buttons = [...bar(true).querySelectorAll<HTMLButtonElement>('button')];
    // The close button stays; archive, trash, read, more and select-all are all disabled.
    expect(buttons.filter((b) => b.disabled)).toHaveLength(5);
  });

  it('nothing is disabled when no run goes', () => {
    const buttons = [...bar(false).querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.some((b) => b.disabled)).toBe(false);
  });
});
