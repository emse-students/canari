// @vitest-environment happy-dom
/**
 * THE SCHOOL MAIL ACTIVATION CARD (owner, 2026-12-08): shown only while the mail switch is on and
 * the account's eligibility is `unknown`; the action re-runs the MiConnect sign-in and records
 * nothing; the cross records `prompt-school-mail` for good.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';
import type { SvelteSet } from 'svelte/reactivity';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {}, w: () => {} } }));
const auth = vi.hoisted(() => ({ start: vi.fn(async (_to: string) => ({})) }));
vi.mock('$lib/stores/auth', () => ({ startSchoolMailActivation: auth.start }));
const mail = vi.hoisted(() => ({ due: false }));
vi.mock('$lib/mail/mailClient.svelte', () => ({ mailActivationDue: () => mail.due }));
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

import SchoolMailActivationCard from './SchoolMailActivationCard.svelte';
import { m } from '$lib/paraglide/messages';
import * as seenModule from '$lib/guidance/seenHelps.svelte';

const seen = (seenModule as unknown as { __seen: SvelteSet<string> }).__seen;
let component: ReturnType<typeof mount> | null = null;
const card = () => document.querySelector('[data-testid="school-mail-activation-card"]');

async function render() {
  component = mount(SchoolMailActivationCard, { target: document.body });
  await tick();
  flushSync();
}

beforeEach(() => {
  auth.start.mockClear();
  seen.clear();
  mail.due = true;
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('the school mail activation card', () => {
  it('shows when the eligibility is unknown with the switch on', async () => {
    await render();
    expect(card()?.textContent).toContain(m.mail_activation_card_text());
  });

  it('shows nothing when the account is not due (no school mail, or the switch is off)', async () => {
    mail.due = false;
    await render();
    expect(card()).toBeNull();
  });

  it('the action re-runs the MiConnect sign-in, returning to the feed, and records nothing', async () => {
    await render();
    (card()!.querySelector('button') as HTMLButtonElement).click();
    expect(auth.start).toHaveBeenCalledWith('/posts');
    expect(seen.has('prompt-school-mail')).toBe(false);
  });

  it('the cross records the help for good', async () => {
    await render();
    (card()!.querySelector('button[aria-label]') as HTMLButtonElement).click();
    flushSync();
    expect(seen.has('prompt-school-mail')).toBe(true);
    expect(card()).toBeNull();
  });
});
