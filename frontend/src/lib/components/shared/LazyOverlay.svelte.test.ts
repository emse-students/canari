// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Host from './LazyOverlayHost.test-helper.svelte';
import Child from './LazyOverlayChild.test-helper.svelte';
import { historyOverlayStackDepth } from '$lib/utils/historyOverlayStack';
import { m } from '$lib/paraglide/messages';

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => toast);

type Loaded = { default: typeof Child };

let component: ReturnType<typeof mount> | null = null;

function close() {
  if (component) unmount(component);
  component = null;
  flushSync();
}

afterEach(() => {
  close();
  document.body.innerHTML = '';
  toast.showToast.mockReset();
});

const spinner = () =>
  document.querySelector<HTMLButtonElement>(`[aria-label="${m.overlay_loading_cancel()}"]`);
const child = () => document.querySelector<HTMLElement>('[data-child]');
/** A load the test answers when it wants. */
function held() {
  let arrive!: () => void;
  let fail!: () => void;
  const promise = new Promise<Loaded>((resolve, reject) => {
    arrive = () => resolve({ default: Child });
    fail = () => reject(new TypeError('no link'));
  });
  return { load: () => promise, arrive, fail };
}
/** Changes what the caller of the overlay holds. */
const set = (next: { busy?: boolean; list?: string }) =>
  (component as unknown as { set: (v: typeof next) => void }).set(next);
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

function open(load: () => Promise<Loaded>, onClose = vi.fn(), onDerive = vi.fn()) {
  component = mount(Host, { target: document.body, props: { load, onClose, onDerive } });
  flushSync();
  return { onClose, onDerive };
}

describe('LazyOverlay', () => {
  it('waits as an overlay: its own history entry, the focus, the keyboard taken down', async () => {
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    field.focus();
    const depth = historyOverlayStackDepth();
    const wait = held();
    open(wait.load);

    expect(historyOverlayStackDepth()).toBe(depth + 1);
    expect(document.activeElement).toBe(spinner());
    wait.arrive();
    await settled();
    flushSync();
    expect(child()!.textContent).toBe('list of reels');
    expect(spinner()).toBeNull();
    expect(historyOverlayStackDepth()).toBe(depth);
    expect(document.activeElement).not.toBe(field);
  });

  it('computes nothing again in the child when a prop it does not read changes', async () => {
    const wait = held();
    const { onDerive } = open(wait.load);
    wait.arrive();
    await settled();
    flushSync();
    expect(onDerive).toHaveBeenCalledTimes(1);

    set({ busy: true });
    flushSync();
    expect(child()!.dataset.busy).toBe('true');
    expect(child()!.textContent).toBe('list of reels');
    expect(onDerive).toHaveBeenCalledTimes(1);

    set({ list: 'recent reels' });
    flushSync();
    expect(child()!.textContent).toBe('list of recent reels');
    expect(onDerive).toHaveBeenCalledTimes(2);
  });

  /** A focused button, as the one a reader opens an overlay from, and the history depth then. */
  function fromAButton() {
    const button = document.body.appendChild(document.createElement('button'));
    button.focus();
    return { button, depth: historyOverlayStackDepth() };
  }

  it.each(['tap', 'Escape'])('%s while loading closes once and draws nothing', async (how) => {
    const opener = fromAButton();
    const wait = held();
    const { onClose } = open(wait.load);
    const button = spinner()!;
    const press = () =>
      how === 'tap'
        ? button.click()
        : window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    press();
    flushSync();
    press();
    expect(onClose).toHaveBeenCalledOnce();
    expect(historyOverlayStackDepth()).toBe(opener.depth);
    expect(document.activeElement).toBe(opener.button);
    wait.arrive();
    await settled();
    flushSync();
    expect(child()).toBeNull();
  });

  it('says nothing of a load that fails after the reader closed it, or after it was removed', async () => {
    const closed = held();
    const first = open(closed.load);
    spinner()!.click();
    closed.fail();
    await settled();
    expect(first.onClose).toHaveBeenCalledOnce();
    close();

    const removed = held();
    const second = open(removed.load);
    close();
    removed.fail();
    await settled();
    expect(second.onClose).not.toHaveBeenCalled();
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it('says so and closes when the chunk does not load', async () => {
    const opener = fromAButton();
    const wait = held();
    const { onClose } = open(wait.load);
    wait.fail();
    await settled();
    flushSync();
    expect(onClose).toHaveBeenCalledOnce();
    expect(toast.showToast).toHaveBeenCalledWith(m.overlay_load_failed(), 'error');
    expect(spinner()).toBeNull();
    expect(historyOverlayStackDepth()).toBe(opener.depth);
    expect(document.activeElement).toBe(opener.button);
  });
});
