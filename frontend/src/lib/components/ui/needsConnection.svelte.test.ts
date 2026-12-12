// @vitest-environment happy-dom
/**
 * THE SHARED "NEEDS A CONNECTION" PRE-FLIGHT (docs/wiki/offline.md, decision 12 of 2026-11-30): a
 * control for an action that cannot be queued is disabled BEFORE the tap while the connectivity
 * verdict says offline, and says why. The source is `connectivity.isOffline` and only it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Button from './Button.svelte';
import NeedsConnectionNote from './NeedsConnectionNote.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { mayRunServerAction, needsConnectionNow } from '$lib/utils/needsConnection';

const mounted: (() => void)[] = [];

beforeEach(() => {
  connectivity.isOnline = true;
  connectivity.serverReachable = true;
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  connectivity.isOnline = true;
  connectivity.serverReachable = true;
});

function renderButton(props: Record<string, unknown>, onclick = vi.fn()): HTMLButtonElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Button, {
    target,
    props: {
      onclick,
      children: createRawSnippet(() => ({ render: () => '<span>pay</span>' })),
      ...props,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target.querySelector('button')!;
}

function renderNote(): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(NeedsConnectionNote, { target, props: {} });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('needsConnectionNow', () => {
  it('follows the connectivity verdict: no network, or a network that reaches nothing', () => {
    expect(needsConnectionNow()).toBe(false);
    connectivity.isOnline = false;
    expect(needsConnectionNow()).toBe(true);
    connectivity.isOnline = true;
    connectivity.serverReachable = false;
    expect(needsConnectionNow()).toBe(true);
    expect(mayRunServerAction('test')).toBe(false);
    connectivity.serverReachable = true;
    expect(mayRunServerAction('test')).toBe(true);
  });
});

describe('Button requiresServer', () => {
  it('stays tappable online', () => {
    const onclick = vi.fn();
    const b = renderButton({ requiresServer: true }, onclick);
    expect(b.disabled).toBe(false);
    b.click();
    expect(onclick).toHaveBeenCalledOnce();
  });

  it('is disabled before the tap when offline, with the reason as its title, and wakes on reconnect', () => {
    connectivity.serverReachable = false;
    const onclick = vi.fn();
    const b = renderButton({ requiresServer: true }, onclick);
    expect(b.disabled).toBe(true);
    expect(b.title).not.toBe('');
    b.click();
    expect(onclick).not.toHaveBeenCalled();
    connectivity.serverReachable = true;
    flushSync();
    expect(b.disabled).toBe(false);
  });

  it('leaves a button without the flag alone, offline', () => {
    connectivity.isOnline = false;
    expect(renderButton({}).disabled).toBe(false);
  });
});

describe('NeedsConnectionNote', () => {
  it('renders nothing online and one status sentence offline', () => {
    expect(renderNote().querySelector('[data-testid="needs-connection-note"]')).toBeNull();
    connectivity.isOnline = false;
    const t = renderNote();
    const note = t.querySelector('[data-testid="needs-connection-note"]')!;
    expect(note.getAttribute('role')).toBe('status');
    expect(note.textContent!.trim().length).toBeGreaterThan(10);
  });
});

describe('a gated control can lift a wrong verdict (no deadlock)', () => {
  /** A probe that answers: it lifts the verdict the way any successful request does. */
  function answeringProbe() {
    const probe = vi.fn(async () => {
      await Promise.resolve();
      connectivity.notifyServerReachable();
      return true;
    });
    connectivity.setReachabilityProbe(probe);
    return probe;
  }
  afterEach(() => connectivity.setReachabilityProbe(null));

  it('a gated button shown on a stalled verdict asks one probe, and wakes when it answers', async () => {
    const probe = answeringProbe();
    connectivity.serverReachable = false;
    const b = renderButton({ requiresServer: true });
    expect(b.disabled).toBe(true);
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
    await vi.waitFor(() => {
      flushSync();
      expect(b.disabled).toBe(false);
    });
  });

  it('asks nothing when the device itself has no link (a probe cannot help)', () => {
    const probe = answeringProbe();
    connectivity.isOnline = false;
    renderButton({ requiresServer: true });
    expect(probe).not.toHaveBeenCalled();
  });

  it('the note offers a Retry that joins or starts the run, and the control wakes on its answer', async () => {
    connectivity.serverReachable = false;
    const probe = vi.fn(async () => false);
    connectivity.setReachabilityProbe(probe);
    const t = renderNote();
    const gated = renderButton({ requiresServer: true });
    await vi.waitFor(() => expect(probe).toHaveBeenCalled());
    expect(gated.disabled).toBe(true);
    // The server answers from now on; the Retry is the explicit way to ask again.
    probe.mockImplementation(async () => {
      connectivity.notifyServerReachable();
      return true;
    });
    (t.querySelector('[data-testid="needs-connection-retry"]') as HTMLButtonElement).click();
    await vi.waitFor(
      () => {
        flushSync();
        expect(gated.disabled).toBe(false);
      },
      { timeout: 6000 }
    );
  });
});
