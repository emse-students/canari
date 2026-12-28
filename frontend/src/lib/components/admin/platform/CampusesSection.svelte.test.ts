// @vitest-environment happy-dom
/**
 * THE CAMPUS AND FORMATION SCREEN (WP-D1b): the outside-grid count is shown, a formation is attached
 * to a campus at once, a detach asks first with what it will clean and sends nothing when cancelled,
 * and a refused write says why in words.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { settleUntilStable } from '../../../../test/flush';
import type { GridOverview } from '$lib/admin/campusGridAdmin';

const api = vi.hoisted(() => ({
  fetchGridOverview: vi.fn(),
  attachCouple: vi.fn(),
  detachCouple: vi.fn(),
  fetchCoupleImpact: vi.fn(),
  publishGrid: vi.fn(),
}));
const confirm = vi.hoisted(() => ({ answer: true, messages: [] as string[] }));

vi.mock('$lib/admin/campusGridAdmin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/admin/campusGridAdmin')>()),
  ...api,
}));
vi.mock('$lib/stores/confirm.svelte', () => ({
  showConfirm: vi.fn(async (message: string) => {
    confirm.messages.push(message);
    return confirm.answer;
  }),
}));
vi.mock('$lib/grid/campusGrid.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/grid/campusGrid.svelte')>()),
  refreshCampusGrid: vi.fn(async () => {}),
}));

import { GridApiError } from '$lib/admin/campusGridAdmin';
import CampusesSection from './CampusesSection.svelte';

const overview = (): GridOverview => ({
  grid: {
    campuses: [
      { slug: 'saint-etienne', label: 'Saint-Étienne' },
      { slug: 'gardanne', label: 'Gardanne' },
    ],
    formations: [
      { slug: 'ICM', label: 'ICM', campuses: ['saint-etienne'] },
      { slug: 'ISMIN', label: 'ISMIN', campuses: ['gardanne'] },
    ],
  },
  outsideGrid: 4,
  withoutSpace: 2,
  miconnect: { at: '2026-12-24T10:00:01Z', ok: true, reason: null },
  journal: [
    {
      id: '1',
      at: '2026-12-24T10:00:00Z',
      actor: null,
      source: 'migration-248',
      action: 'couple_detached',
      formation: 'ISMIN',
      campus: 'saint-etienne',
      detail: {},
    },
  ],
});

const mounted: (() => void)[] = [];
afterEach(() => {
  mounted.splice(0).forEach((f) => f());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  Object.values(api).forEach((f) => f.mockReset());
  confirm.answer = true;
  confirm.messages = [];
});

async function render() {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  api.fetchGridOverview.mockResolvedValue(overview());
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(CampusesSection, { target, props: { title: 'Campus' } });
  mounted.push(() => unmount(component));
  await settleUntilStable(() => target.textContent);
  return target;
}

const box = (t: HTMLElement, formation: string, campus: string) =>
  t.querySelector(`[data-testid="couple-${formation}-${campus}"]`) as HTMLInputElement;

describe('CampusesSection', () => {
  it('counts the profiles outside the grid and lists the journal', async () => {
    const t = await render();
    expect(t.querySelector('[data-testid="grid-outside"]')?.textContent).toBe('4');
    expect(t.querySelector('[data-testid="grid-without-space"]')?.textContent).toBe('2');
    expect(t.querySelectorAll('[data-testid="grid-journal-line"]')).toHaveLength(1);
    expect(box(t, 'ICM', 'saint-etienne').checked).toBe(true);
    expect(box(t, 'ICM', 'gardanne').checked).toBe(false);
  });

  it('attaching a formation to a campus is sent at once', async () => {
    const t = await render();
    api.attachCouple.mockResolvedValue(undefined);
    box(t, 'ICM', 'gardanne').click();
    await settleUntilStable(() => t.textContent);
    expect(api.attachCouple).toHaveBeenCalledWith('ICM', 'gardanne');
  });

  it('detaching asks first with the counts, and sends nothing when cancelled', async () => {
    const t = await render();
    api.fetchCoupleImpact.mockResolvedValue({
      rules: 3,
      rulesKept: 5,
      grants: 1,
      governor: 'assoc',
      users: 0,
      posterMaps: 0,
      subscriptions: 0,
      monthLinks: 0,
      pins: 0,
      reachCleaned: 0,
      monthProjectsLost: 0,
      pinsLost: 0,
      reachLost: 0,
    });
    confirm.answer = false;
    box(t, 'ICM', 'saint-etienne').click();
    await settleUntilStable(() => t.textContent);
    expect(confirm.messages).toHaveLength(1);
    expect(confirm.messages[0]).toContain('3');
    expect(api.detachCouple).not.toHaveBeenCalled();
    confirm.answer = true;
    api.detachCouple.mockResolvedValue({});
    box(t, 'ICM', 'saint-etienne').click();
    await settleUntilStable(() => t.textContent);
    expect(api.detachCouple).toHaveBeenCalledWith('ICM', 'saint-etienne');
  });

  it('content that would lose its last space blocks the detach without asking', async () => {
    const t = await render();
    api.fetchCoupleImpact.mockResolvedValue({
      rules: 0,
      rulesKept: 0,
      grants: 0,
      governor: null,
      users: 0,
      posterMaps: 1,
      subscriptions: 0,
      monthLinks: 0,
      pins: 0,
      reachCleaned: 0,
      monthProjectsLost: 0,
      pinsLost: 0,
      reachLost: 0,
    });
    box(t, 'ICM', 'saint-etienne').click();
    await settleUntilStable(() => t.textContent);
    flushSync();
    expect(confirm.messages).toHaveLength(0);
    expect(api.detachCouple).not.toHaveBeenCalled();
    expect(t.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('a month project left with no space blocks the detach too, with the count in the sentence', async () => {
    const t = await render();
    api.fetchCoupleImpact.mockResolvedValue({
      rules: 0,
      rulesKept: 0,
      grants: 0,
      governor: null,
      users: 0,
      posterMaps: 0,
      subscriptions: 0,
      monthLinks: 0,
      pins: 0,
      reachCleaned: 0,
      monthProjectsLost: 3,
      pinsLost: 0,
      reachLost: 0,
    });
    box(t, 'ICM', 'saint-etienne').click();
    await settleUntilStable(() => t.textContent);
    flushSync();
    expect(confirm.messages).toHaveLength(0);
    expect(api.detachCouple).not.toHaveBeenCalled();
    expect(t.querySelector('[role="alert"]')?.textContent).toContain('3');
  });

  it('shows whether MiConnect holds the grid, and publishes again on demand', async () => {
    const t = await render();
    expect(t.querySelector('[data-testid="grid-miconnect"]')?.textContent).toContain('MiConnect');
    api.publishGrid.mockResolvedValue(undefined);
    (t.querySelector('[data-testid="grid-miconnect"] button') as HTMLButtonElement).click();
    await settleUntilStable(() => t.textContent);
    expect(api.publishGrid).toHaveBeenCalledTimes(1);
  });

  it('a failed push leaves the change saved: the screen reads the grid again and says why', async () => {
    const t = await render();
    api.attachCouple.mockRejectedValue(
      new GridApiError(502, 'GRID_PUSH_FAILED', { reason: 'unreachable' })
    );
    const reads = api.fetchGridOverview.mock.calls.length;
    box(t, 'ICM', 'gardanne').click();
    await settleUntilStable(() => t.textContent);
    flushSync();
    expect(api.fetchGridOverview.mock.calls.length).toBe(reads + 1);
    expect(t.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('a refused write says why, from its code', async () => {
    const t = await render();
    api.attachCouple.mockRejectedValue(new GridApiError(409, 'GRID_COUPLE_EXISTS'));
    box(t, 'ICM', 'gardanne').click();
    await settleUntilStable(() => t.textContent);
    expect(t.querySelector('[role="alert"]')).not.toBeNull();
  });
});
