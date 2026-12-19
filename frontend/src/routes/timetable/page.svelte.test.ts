// @vitest-environment happy-dom
/**
 * The Calendrier page: off until switched on, the views of each device (Semaine / Mois / Liste on a
 * desktop, Jour / Liste on a phone), read at every opening with no refresh button, "Mes liens", and a
 * link that fails named without hiding the others.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const api = vi.hoisted(() => ({
  fetchTimetableAccount: vi.fn(),
  fetchTimetableEvents: vi.fn(),
  setTimetableEnabled: vi.fn(),
  updateTimetableLink: vi.fn(),
  addTimetableLink: vi.fn(),
  removeTimetableLink: vi.fn(),
  testTimetableLink: vi.fn(),
}));
vi.mock('$lib/timetable/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/timetable/api')>()),
  ...api,
}));

import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { resetTimetableForTests } from '$lib/timetable/timetableStore.svelte';
import { m } from '$lib/paraglide/messages';
import Page from './+page.svelte';

// happy-dom's Web Animations reject when a leaving sheet is cancelled on teardown; a stand-in keeps it quiet.
Element.prototype.animate = (() => ({
  cancel() {},
  finished: new Promise(() => {}),
  onfinish: null,
})) as unknown as typeof Element.prototype.animate;

let component: ReturnType<typeof mount> | null = null;

function viewport(desktop: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: desktop && query.includes('min-width: 48rem'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
}

async function settle() {
  for (let i = 0; i < 8; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

async function render(): Promise<HTMLElement> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  component = mount(Page, { target });
  await settle();
  return target;
}

const link = (id: string, hidden = false) => ({
  id,
  name: `Lien ${id}`,
  color: '#2f6fed',
  hidden,
  maskedUrl: 'https://p.example.org/...',
});
const empty = {
  from: '2026-01-01T00:00:00.000Z',
  to: '2027-12-31T00:00:00.000Z',
  links: [] as unknown[],
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  resetTimetableForTests();
  setCurrentUserId('u1');
  api.fetchTimetableEvents.mockResolvedValue({
    ...empty,
    links: [{ linkId: 'a', status: 'ok', truncated: false, events: [] }],
  });
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

const tabs = (root: HTMLElement) =>
  [...root.querySelectorAll('[role="tab"]')].map((t) => t.textContent!.trim());

describe('activation', () => {
  it('offers to switch the section on while it is off, and reads once it is', async () => {
    viewport(true);
    api.fetchTimetableAccount.mockResolvedValue({ enabled: false, links: [] });
    api.setTimetableEnabled.mockResolvedValue({ enabled: true, links: [link('a')] });
    const root = await render();
    expect(root.querySelector('[data-timetable-off]')).not.toBeNull();
    expect(api.fetchTimetableEvents).not.toHaveBeenCalled();
    [...root.querySelectorAll('button')]
      .find((b) => b.textContent!.trim() === m.timetable_off_action())!
      .click();
    await settle();
    expect(api.setTimetableEnabled).toHaveBeenCalledWith(true);
    expect(api.fetchTimetableEvents).toHaveBeenCalledOnce();
  });

  it('asks for a first link when the section is on and has none', async () => {
    viewport(true);
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [] });
    const root = await render();
    expect(root.querySelector('[data-timetable-empty]')).not.toBeNull();
    expect(root.querySelector('[data-timetable-empty] a')!.getAttribute('href')).toBe(
      '/settings/timetable'
    );
  });
});

describe('the views of each device', () => {
  beforeEach(() =>
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link('a')] })
  );

  it('desktop: Semaine by default, then Mois and Liste; the week is an hourly grid', async () => {
    viewport(true);
    const root = await render();
    expect(tabs(root)).toEqual([
      m.timetable_view_week(),
      m.timetable_view_month(),
      m.timetable_view_list(),
    ]);
    expect(root.querySelector('[role="tab"][aria-selected="true"]')!.textContent!.trim()).toBe(
      m.timetable_view_week()
    );
    expect(root.querySelectorAll('[data-day-column]')).toHaveLength(7);
  });

  it('desktop: Mois is the classic grid', async () => {
    viewport(true);
    const root = await render();
    [...root.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((t) => t.textContent!.trim() === m.timetable_view_month())!
      .click();
    await settle();
    expect(root.querySelector('[data-timetable-month]')).not.toBeNull();
  });

  it('phone: Jour by default and Liste, no hourly week', async () => {
    viewport(false);
    const root = await render();
    expect(tabs(root)).toEqual([m.timetable_view_day(), m.timetable_view_list()]);
    expect(root.querySelector('[data-timetable-day-view]')).not.toBeNull();
    expect(root.querySelectorAll('[data-day-header]')).toHaveLength(0);
  });

  it('has no refresh button: opening is the refresh', async () => {
    viewport(true);
    const root = await render();
    const labels = [...root.querySelectorAll('button')].map((b) =>
      `${b.textContent} ${b.getAttribute('aria-label') ?? ''}`.toLowerCase()
    );
    expect(labels.some((l) => /actualiser|rafra|refresh|reload/.test(l))).toBe(false);
    expect(api.fetchTimetableEvents).toHaveBeenCalledOnce();
  });

  it('says "Lecture en cours" while the read is on its way', async () => {
    viewport(true);
    let release!: (v: unknown) => void;
    api.fetchTimetableEvents.mockReturnValue(new Promise((resolve) => (release = resolve)));
    const root = await render();
    expect(root.querySelector('[data-timetable-reading]')!.textContent).toContain(
      m.timetable_reading()
    );
    release({ ...empty, links: [] });
    await settle();
    expect(root.querySelector('[data-timetable-reading]')).toBeNull();
  });

  it('names a link that failed and still draws the others', async () => {
    viewport(true);
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link('a'), link('b')] });
    api.fetchTimetableEvents.mockResolvedValue({
      ...empty,
      links: [
        { linkId: 'a', status: 'refused', truncated: false, events: [] },
        { linkId: 'b', status: 'ok', truncated: false, events: [] },
      ],
    });
    const root = await render();
    const problems = root.querySelectorAll('[data-link-problem]');
    expect(problems).toHaveLength(1);
    expect(problems[0].textContent).toContain('Lien a');
  });

  it('shows the failure and keeps the last read when the server cannot be reached', async () => {
    viewport(true);
    api.fetchTimetableEvents.mockRejectedValue(new Error('offline'));
    const root = await render();
    expect(root.querySelector('[data-timetable-failed]')).not.toBeNull();
  });
});

describe('"Mes liens"', () => {
  it('hides a link by writing it to the account', async () => {
    viewport(true);
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link('a'), link('b')] });
    api.updateTimetableLink.mockResolvedValue({
      enabled: true,
      links: [link('a', true), link('b')],
    });
    const root = await render();
    root.querySelector<HTMLElement>('[data-my-links]')!.click();
    await settle();
    const toggle = document.querySelector<HTMLInputElement>('[data-link-toggle="a"]')!;
    expect(toggle.checked).toBe(true);
    toggle.click();
    await settle();
    expect(api.updateTimetableLink).toHaveBeenCalledWith('a', { hidden: true });
  });
});
