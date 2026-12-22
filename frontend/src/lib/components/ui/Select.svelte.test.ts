// @vitest-environment happy-dom
/**
 * A SELECT WITHOUT A VISIBLE LABEL STILL HAS A NAME: `accessibleName` reaches the trigger, so a
 * screen reader says "Column - Piano" and not "button Piano" (the column choice of a booking space,
 * whose label is a heading drawn elsewhere).
 */
import { it, expect, afterEach, afterAll } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import Select from './Select.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

afterAll(adoptTransitionAnimations());
const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const options = [
  { value: 'a', label: 'Piano' },
  { value: 'b', label: 'Batterie' },
];

function render(props: Record<string, unknown>) {
  const target = document.body.appendChild(document.createElement('div'));
  const c = mount(Select, {
    target,
    props: { value: 'a', options, onValueChange: () => {}, ...props },
  });
  mounted.push(() => unmount(c));
  flushSync();
  return target;
}

it('names the trigger from accessibleName when there is no visible label', () => {
  const target = render({ accessibleName: 'Colonne' });
  expect(target.querySelector('button')?.getAttribute('aria-label')).toBe('Colonne - Piano');
});

it('keeps the visible label as the name when one is given', () => {
  const target = render({ label: 'Salle', accessibleName: 'Colonne' });
  expect(target.querySelector('button')?.getAttribute('aria-label')).toBe('Salle - Piano');
});
