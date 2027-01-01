// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import LazyOverlay from './LazyOverlay.svelte';
import PostCodeBlock from '../posts/PostCodeBlock.svelte';
import { m } from '$lib/paraglide/messages';

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => toast);

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
  toast.showToast.mockReset();
});

type Loaded = { default: Component<{ lang: string; text: string }> };
const props = { lang: 'js', text: 'x' };
const spinner = () =>
  document.querySelector<HTMLButtonElement>(`[aria-label="${m.overlay_loading_cancel()}"]`);

function open(load: () => Promise<Loaded>, onClose: () => void) {
  component = mount(LazyOverlay as unknown as Component<Record<string, unknown>>, {
    target: document.body,
    props: { load, props, onClose, name: 'test' },
  });
  flushSync();
}

describe('LazyOverlay', () => {
  it('waits on a spinner that closes, then draws the loaded component with its props', async () => {
    const onClose = vi.fn();
    let arrive!: (mod: Loaded) => void;
    open(() => new Promise<Loaded>((resolve) => (arrive = resolve)), onClose);
    spinner()!.click();
    expect(onClose).toHaveBeenCalledOnce();
    arrive({ default: PostCodeBlock });
    await vi.waitFor(() => expect(document.querySelector('code')).not.toBeNull());
    expect(spinner()).toBeNull();
  });

  it('says so and closes when the chunk does not load', async () => {
    const onClose = vi.fn();
    open(() => Promise.reject(new TypeError('no link')), onClose);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(toast.showToast).toHaveBeenCalledWith(m.overlay_load_failed(), 'error');
    await vi.waitFor(() => expect(spinner()).toBeNull());
  });
});
