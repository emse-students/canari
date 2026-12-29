// @vitest-environment happy-dom
/**
 * THE SLICE LINE of an event (reform 4.3): nothing for a single slice, a reason only when it is
 * not blank, the platform label for the admin's slice, and two lines of one governor name never
 * share a key.
 */
import { it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import EventSlicesLine from './EventSlicesLine.svelte';
import { m } from '$lib/paraglide/messages';
import type { EventSliceLine } from '$lib/associations/eventSlices';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function draw(slices: EventSliceLine[]): string | null {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const c = mount(EventSlicesLine, { target, props: { slices } });
  mounted.push(() => unmount(c));
  flushSync();
  return target.querySelector('[data-testid="event-slices-line"]')?.textContent ?? null;
}

const s = (
  governorId: string | null,
  governorName: string | null,
  verdict: EventSliceLine['verdict'],
  reason: string | null = null
): EventSliceLine => ({ governorId, governorName, verdict, reason });

it('draws no line for a single slice', () => {
  expect(draw([s('g1', 'BDE', 'pending')])).toBeNull();
});

it('adds a reason only when it is not blank', () => {
  const text = draw([
    s('g1', 'Alpha', 'rejected', '   '),
    s('g2', 'Beta', 'rejected', 'too late'),
  ])!;
  expect(text).toContain('Beta (too late)');
  expect(text).toContain(m.asso_calendar_slice_rejected() + 'Alpha');
  expect(text).not.toContain('Alpha (');
});

it('names the platform administration for a null governor', () => {
  const text = draw([s('g1', 'BDE', 'validated'), s(null, null, 'pending')])!;
  expect(text).toContain(m.asso_calendar_slice_platform());
});

it('keys the refused lines by governor id, so two equal names do not collide', () => {
  const text = draw([s('g1', 'BDE', 'rejected', 'a'), s('g2', 'BDE', 'rejected', 'b')])!;
  expect(text).toContain('(a)');
  expect(text).toContain('(b)');
});
