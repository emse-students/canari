// @vitest-environment happy-dom
/** The Calendrier settings: the switch, the school portal recognised (name prefilled), the real help steps with their warning, the privacy note, Tester and Retirer. */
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
vi.mock('$lib/stores/confirm.svelte', () => ({ showConfirm: vi.fn(async () => true) }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));

import { showConfirm } from '$lib/stores/confirm.svelte';
import { showToast } from '$lib/stores/toast.svelte';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { resetTimetableForTests } from '$lib/timetable/timetableStore.svelte';
import { entryKey, sessionIdOf, valueOf } from '$lib/timetable/personalLayer';
import {
  editPersonalLayer,
  loadPersisted,
  resetPersonalLayerSyncForTests,
  setPersonalCarrier,
} from '$lib/timetable/personalLayerSync';
import { m } from '$lib/paraglide/messages';
import Section from './SettingsTimetableSection.svelte';

let component: ReturnType<typeof mount> | null = null;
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
  component = mount(Section, { target });
  await settle();
  return target;
}
/**
 * The row of a saved link exists only once the mocked account fetch has resolved and the list
 * rendered; waiting on the element itself is the readiness, not a fixed number of ticks.
 */
async function linkControl(root: HTMLElement, selector: string): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const el = root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`not rendered yet: ${selector}`);
    return el;
  });
}
function type(el: HTMLInputElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

const link = {
  id: 'l1',
  name: 'EDT',
  color: '#2f6fed',
  hidden: false,
  maskedUrl: 'https://portail.emse.fr/...',
};
const FICTIONAL = 'https://portail.emse.fr/ics/fictional-code-0000.ics';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
/** Real notes in the real sealed copy: the section's confirmation reads THAT, never a store it mocks. */
async function seedNotes(count: number): Promise<string[]> {
  const keys: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const key = entryKey('n', sessionIdOf('l1', `u${i}`, '')!);
    expect((await editPersonalLayer(key, { at: '2026-12-21T08:00:00.000Z', t: 'n' })).ok).toBe(
      true
    );
    keys.push(key);
  }
  return keys;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  resetPersonalLayerSyncForTests();
  setPersonalCarrier({
    deviceId: 'devA',
    deviceKey: () => KEY,
    findSelf: async () => null,
    ensureSelf: async () => null,
    send: async () => true,
  });
  resetTimetableForTests();
  setCurrentUserId('u1');
  api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [link] });
});
afterEach(() => {
  resetPersonalLayerSyncForTests();
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('the help and the privacy note', () => {
  it('gives the real steps of the school portal and warns that the link is personal', async () => {
    const root = await render();
    const help = root.querySelector('[data-timetable-help]')!;
    expect(help.querySelectorAll('li')).toHaveLength(4);
    expect(help.textContent).toContain('promethee.emse.fr');
    expect(help.textContent).toContain('Abonnement Ical');
    expect(help.querySelector('[data-help-warning]')!.textContent).toContain(
      m.timetable_help_warning()
    );
    expect(help.textContent).not.toMatch(/confirm/i);
  });

  it('says the link is encrypted, follows the account and is read when the section opens, with no course kept', async () => {
    const root = await render();
    expect(root.querySelector('[data-timetable-privacy]')!.textContent).toBe(m.timetable_privacy());
  });
});

describe('adding a link', () => {
  it('recognises the school portal host and prefills the name once, leaving a typed name alone', async () => {
    const root = await render();
    const [url, name] = [
      ...root.querySelectorAll<HTMLInputElement>(
        '[data-add-link-form] input[type="text"], [data-add-link-form] input:not([type])'
      ),
    ];
    type(url, FICTIONAL);
    await settle();
    expect(root.querySelector('[data-emse-recognised]')).not.toBeNull();
    expect(name.value).toBe(m.timetable_emse_default_name());
  });

  it('does not overwrite a name the person typed', async () => {
    const root = await render();
    const [url, name] = [...root.querySelectorAll<HTMLInputElement>('[data-add-link-form] input')];
    type(name, 'Mon planning');
    type(url, FICTIONAL);
    await settle();
    expect(name.value).toBe('Mon planning');
  });

  it('sends the pasted link once and clears the field afterwards', async () => {
    api.addTimetableLink.mockResolvedValue({ enabled: true, links: [link] });
    const root = await render();
    const [url, name] = [...root.querySelectorAll<HTMLInputElement>('[data-add-link-form] input')];
    type(url, `webcal://portail.emse.fr/ics/fictional-code-0000.ics`);
    type(name, 'EDT');
    await settle();
    root.querySelector<HTMLFormElement>('[data-add-link-form]')!.requestSubmit();
    await settle();
    expect(api.addTimetableLink).toHaveBeenCalledWith({
      name: 'EDT',
      url: 'webcal://portail.emse.fr/ics/fictional-code-0000.ics',
      color: '#2f6fed',
    });
    expect(url.value).toBe('');
  });
});

describe('a saved link', () => {
  it('shows only the masked link, never the link', async () => {
    const root = await render();
    expect(root.textContent).toContain('https://portail.emse.fr/...');
    expect(root.textContent).not.toContain('fictional-code');
  });

  it('"Tester" reads it by id and says how many lessons it gives', async () => {
    api.testTimetableLink.mockResolvedValue({ status: 'ok', eventCount: 12 });
    const root = await render();
    (await linkControl(root, '[data-test-link="l1"]')).click();
    await settle();
    expect(api.testTimetableLink).toHaveBeenCalledWith({ id: 'l1' });
    expect(root.querySelector('[data-link-row="l1"] [role="status"]')!.textContent).toContain('12');
  });

  it('"Tester" names a refused link', async () => {
    api.testTimetableLink.mockResolvedValue({ status: 'refused', eventCount: 0 });
    const root = await render();
    (await linkControl(root, '[data-test-link="l1"]')).click();
    await settle();
    expect(root.querySelector('[data-link-row="l1"] [role="status"]')!.textContent).toContain(
      m.timetable_status_refused()
    );
  });

  it('"Retirer" removes it after a confirmation', async () => {
    api.removeTimetableLink.mockResolvedValue({ enabled: true, links: [] });
    const root = await render();
    (await linkControl(root, '[data-remove-link="l1"]')).click();
    await vi.waitFor(() => expect(api.removeTimetableLink).toHaveBeenCalledWith('l1'));
  });
});

describe('removing a link that carries notes', () => {
  it('says, before anything is erased, that its notes go too, with the Calendrier off or not yet loaded', async () => {
    await seedNotes(3);
    api.removeTimetableLink.mockResolvedValue({ enabled: false, links: [] });
    // The switch is off: the screen's own copy of the layer is never loaded, only the sealed one holds the notes.
    api.fetchTimetableAccount.mockResolvedValue({ enabled: false, links: [link] });
    const root = await render();
    (await linkControl(root, '[data-remove-link="l1"]')).click();
    await settle();
    expect(vi.mocked(showConfirm).mock.calls.at(-1)![0]).toContain(
      m.timetable_remove_confirm_layer()
    );
  });

  it('deletes exactly the notes it announced, once the member confirms', async () => {
    const keys = await seedNotes(2);
    api.removeTimetableLink.mockResolvedValue({ enabled: true, links: [] });
    const root = await render();
    (await linkControl(root, '[data-remove-link="l1"]')).click();
    await settle();
    expect(vi.mocked(showConfirm).mock.calls.at(-1)![0]).toContain(
      m.timetable_remove_confirm_layer()
    );
    await vi.waitFor(async () => {
      const layer = (await loadPersisted('u1', KEY)).layer;
      for (const k of keys) expect(valueOf(layer, k)).toBeNull();
    });
  });

  it('erases nothing when the member declines', async () => {
    const keys = await seedNotes(3);
    vi.mocked(showConfirm).mockResolvedValueOnce(false);
    const root = await render();
    (await linkControl(root, '[data-remove-link="l1"]')).click();
    await settle();
    expect(api.removeTimetableLink).not.toHaveBeenCalled();
    const layer = (await loadPersisted('u1', KEY)).layer;
    for (const k of keys) expect(valueOf(layer, k)).not.toBeNull();
  });

  it('says it even when the link has no note yet: the removal always writes the link floor', async () => {
    api.removeTimetableLink.mockResolvedValue({ enabled: true, links: [] });
    const root = await render();
    (await linkControl(root, '[data-remove-link="l1"]')).click();
    await settle();
    expect(vi.mocked(showConfirm).mock.calls.at(-1)![0]).toContain(
      m.timetable_remove_confirm_layer()
    );
  });

  it('refuses the removal, visibly, when the notes cannot be read now', async () => {
    resetPersonalLayerSyncForTests(); // no carrier: the sealed copy cannot be reached
    const root = await render();
    (await linkControl(root, '[data-remove-link="l1"]')).click();
    await settle();
    expect(showConfirm).not.toHaveBeenCalled();
    expect(api.removeTimetableLink).not.toHaveBeenCalled();
    expect(vi.mocked(showToast)).toHaveBeenCalledWith(
      m.timetable_remove_blocked_unreadable(),
      'error'
    );
  });
});

describe('the switch', () => {
  it('writes the new state to the account', async () => {
    api.fetchTimetableAccount.mockResolvedValue({ enabled: false, links: [] });
    api.setTimetableEnabled.mockResolvedValue({ enabled: true, links: [] });
    const root = await render();
    root.querySelector<HTMLElement>('[role="switch"], input[type="checkbox"]')!.click();
    await settle();
    expect(api.setTimetableEnabled).toHaveBeenCalledWith(true);
  });
});
