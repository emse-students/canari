// @vitest-environment happy-dom
/**
 * The host's mid-game roster: hidden until opened, one remove gesture per player, a hidden pseudonym
 * drawn with the neutral label (never blank), and nothing at all when nobody is in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';

vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import HostRoster from './HostRoster.svelte';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function show(props: ComponentProps<typeof HostRoster>) {
  document.body.innerHTML = '';
  const app = mount(HostRoster, { target: document.body, props });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  return document.body;
}

const players = [
  { playerId: 'p1', name: 'Ana' },
  { playerId: 'p2', name: '', nameHidden: true as const },
];

describe('HostRoster', () => {
  it('draws nothing without players', () => {
    expect(show({ players: [], onRemove: vi.fn() }).innerHTML).not.toContain('roster-toggle');
  });

  it('opens on the toggle and asks to remove the tapped player with the label the host reads', () => {
    const onRemove = vi.fn();
    const body = show({ players, onRemove });
    expect(body.querySelectorAll('[data-testid="roster-remove"]')).toHaveLength(0);
    (body.querySelector('[data-testid="roster-toggle"]') as HTMLElement).click();
    flushSync();
    const buttons = body.querySelectorAll('[data-testid="roster-remove"]');
    expect(buttons).toHaveLength(2);
    (buttons[0] as HTMLElement).click();
    expect(onRemove).toHaveBeenCalledWith('p1', 'Ana');
    (buttons[1] as HTMLElement).click();
    // A hidden pseudonym is asked about under the neutral label, never an empty string.
    expect(onRemove.mock.calls[1][0]).toBe('p2');
    expect(onRemove.mock.calls[1][1]).not.toBe('');
  });
});
