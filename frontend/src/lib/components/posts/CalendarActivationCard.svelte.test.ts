// @vitest-environment happy-dom
/**
 * THE CALENDRIER ACTIVATION CARD (owner, 2026-12-19): shown only while the account is known and the
 * section is off; "Activer" runs the shared activation then opens the page; the cross records
 * `prompt-calendar-activation` for good; a failure is said on the card.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';
import type { SvelteSet } from 'svelte/reactivity';

const logged = vi.hoisted(() => ({ w: vi.fn() }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {}, w: logged.w } }));
const nav = vi.hoisted(() => ({ goto: vi.fn(async (_to: string) => {}) }));
vi.mock('$app/navigation', () => ({ goto: nav.goto }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
const tt = vi.hoisted(() => ({
  account: null as { enabled: boolean } | null,
  activate: vi.fn(async (_a: Date) => {}),
}));
vi.mock('$lib/timetable/timetableStore.svelte', () => ({
  timetableAccount: () => tt.account,
  activateTimetable: tt.activate,
}));
vi.mock('$lib/timetable/api', () => ({ timetableErrorText: () => 'Activation impossible' }));
vi.mock('$lib/guidance/seenHelps.svelte', async () => {
  const { SvelteSet } = await import('svelte/reactivity');
  const seen = new SvelteSet<string>();
  return {
    seenHelps: {
      ready: true,
      has: (id: string) => seen.has(id),
      markSeen: (id: string) => void seen.add(id),
    },
    __seen: seen,
  };
});

import CalendarActivationCard from './CalendarActivationCard.svelte';
import { m } from '$lib/paraglide/messages';
import * as seenModule from '$lib/guidance/seenHelps.svelte';

const seen = (seenModule as unknown as { __seen: SvelteSet<string> }).__seen;
let component: ReturnType<typeof mount> | null = null;
const card = () => document.querySelector('[data-testid="calendar-activation-card"]');

async function render() {
  component = mount(CalendarActivationCard, { target: document.body });
  await tick();
  flushSync();
}

beforeEach(() => {
  tt.activate.mockReset().mockResolvedValue(undefined);
  nav.goto.mockReset().mockResolvedValue(undefined);
  tt.account = { enabled: false };
  seen.clear();
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('the Calendrier activation card', () => {
  it('shows while the section is off', async () => {
    await render();
    expect(card()?.textContent).toContain(m.timetable_card_text());
  });

  it('is hidden once the section is on', async () => {
    tt.account = { enabled: true };
    await render();
    expect(card()).toBeNull();
  });

  it('is hidden while the account is not known yet', async () => {
    tt.account = null;
    await render();
    expect(card()).toBeNull();
  });

  it('is hidden once dismissed, from the durable help', async () => {
    seen.add('prompt-calendar-activation');
    await render();
    expect(card()).toBeNull();
  });

  it('the cross records the help for good', async () => {
    await render();
    (card()!.querySelector('button[aria-label]') as HTMLButtonElement).click();
    flushSync();
    expect(seen.has('prompt-calendar-activation')).toBe(true);
    expect(card()).toBeNull();
  });

  it('Activer calls the shared activation, then opens the page', async () => {
    await render();
    (card()!.querySelector('button') as HTMLButtonElement).click();
    await tick();
    expect(tt.activate).toHaveBeenCalledTimes(1);
    expect(tt.activate).toHaveBeenCalledWith(null);
    expect(nav.goto).toHaveBeenCalledWith('/timetable');
    expect(seen.has('prompt-calendar-activation')).toBe(false);
  });

  it('says so when the activation fails, logs it and stays on the feed', async () => {
    tt.activate.mockRejectedValueOnce(new Error('503'));
    await render();
    (card()!.querySelector('button') as HTMLButtonElement).click();
    await tick();
    flushSync();
    expect(card()?.textContent).toContain('Activation impossible');
    expect(logged.w).toHaveBeenCalled();
    expect(nav.goto).not.toHaveBeenCalled();
  });
});
