// @vitest-environment happy-dom
/**
 * G-SEATS: the picker draws one named field per guest beyond the respondent, the stepper clamps to
 * what the form allows, and a typed name lands in the bound party the page sends.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { SOLO, type Party } from '$lib/forms/seats';
import SeatsPicker from './SeatsPicker.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render(max: number) {
  const state = $state<{ party: Party }>({ party: SOLO });
  const target = document.body.appendChild(document.createElement('div'));
  const instance = mount(SeatsPicker, {
    target,
    props: {
      max,
      get party() {
        return state.party;
      },
      set party(v: Party) {
        state.party = v;
      },
    },
  });
  mounted.push(() => unmount(instance));
  flushSync();
  return { target, state };
}

function press(target: HTMLElement, label: string) {
  const button = target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button).not.toBeNull();
  button!.click();
  flushSync();
}

describe('SeatsPicker', () => {
  it('draws no guest field for one seat, one per extra seat after a step up', () => {
    const { target, state } = render(3);
    expect(target.querySelectorAll('input')).toHaveLength(0);
    press(target, m.form_seats_more());
    expect(state.party.seats).toBe(2);
    expect(target.querySelectorAll('input')).toHaveLength(1);
    press(target, m.form_seats_more());
    expect(target.querySelectorAll('input')).toHaveLength(2);
  });

  it('stops at the form maximum and cannot go below one seat', () => {
    const { target, state } = render(2);
    const less = target.querySelector<HTMLButtonElement>(
      `button[aria-label="${m.form_seats_less()}"]`
    )!;
    expect(less.disabled).toBe(true);
    press(target, m.form_seats_more());
    const more = target.querySelector<HTMLButtonElement>(
      `button[aria-label="${m.form_seats_more()}"]`
    )!;
    expect(more.disabled).toBe(true);
    expect(state.party.seats).toBe(2);
  });

  it('writes a typed guest name into the bound party', () => {
    const { target, state } = render(3);
    press(target, m.form_seats_more());
    const input = target.querySelector<HTMLInputElement>('input')!;
    input.value = 'Camille Durand';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(state.party.names).toEqual(['Camille Durand']);
  });
});
