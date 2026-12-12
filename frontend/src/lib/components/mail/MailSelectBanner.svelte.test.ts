// @vitest-environment happy-dom
/**
 * THE WHOLE-FOLDER BANNER: offered only when every loaded row is selected and the folder holds more,
 * it names the count once the whole folder is chosen, and shows the progress of a batched action.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import MailSelectBanner from './MailSelectBanner.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render(props: Partial<ComponentProps<typeof MailSelectBanner>> = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const onSelectWhole = vi.fn();
  const onCancel = vi.fn();
  const app = mount(MailSelectBanner, {
    target,
    props: {
      offerWhole: false,
      wholeTotal: null,
      reading: null,
      progress: null,
      loaded: 50,
      folderName: 'Boite de reception',
      onSelectWhole,
      onCancel,
      ...props,
    },
  });
  mounted.push(() => unmount(app));
  flushSync();
  return { target, onSelectWhole, onCancel };
}

describe('MailSelectBanner', () => {
  it('shows nothing when the whole folder is not on offer', () => {
    const { target } = render();
    expect(target.querySelector('[data-mail-select-banner]')).toBeNull();
  });

  it('offers the whole folder, naming the folder, and the button asks for it', () => {
    const { target, onSelectWhole } = render({ offerWhole: true });
    const banner = target.querySelector('[data-mail-select-banner="offer"]')!;
    expect(banner.textContent).toContain('50');
    const button = banner.querySelector('button')!;
    expect(button.textContent).toContain('Boite de reception');
    button.click();
    expect(onSelectWhole).toHaveBeenCalledOnce();
  });

  it('names the count once the whole folder is selected, and cancels', () => {
    const { target, onCancel } = render({ offerWhole: true, wholeTotal: 1234 });
    const banner = target.querySelector('[data-mail-select-banner="whole"]')!;
    expect(banner.textContent).toContain('1234');
    banner.querySelector('button')!.click();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('shows the count being read, then the progress of an action', () => {
    expect(
      render({ reading: 700 }).target.querySelector('[data-mail-select-banner="reading"]')
        ?.textContent
    ).toContain('700');
    const progress = render({ progress: { handled: 400, total: 1234 }, wholeTotal: 1234 }).target;
    const text = progress.querySelector('[data-mail-select-banner="progress"]')?.textContent;
    expect(text).toContain('400');
    expect(text).toContain('1234');
  });
});
