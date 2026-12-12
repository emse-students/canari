// @vitest-environment happy-dom
/**
 * "ENVOYER MON JOURNAL A L'EQUIPE" in Settings > About: nothing is read or sent before the member
 * confirms; the confirmation says what leaves, that message contents never do, and who reads it;
 * each typed failure has its own sentence.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const h = vi.hoisted(() => ({
  confirm: vi.fn<(message: string, opts?: unknown) => Promise<boolean>>(),
  send: vi.fn<() => Promise<void>>(),
  toast: vi.fn(),
}));
vi.mock('$lib/stores/confirm.svelte', () => ({
  showConfirm: (message: string, opts?: unknown) => h.confirm(message, opts),
}));
vi.mock('$lib/stores/toast.svelte', () => ({
  showToast: (...a: unknown[]) => h.toast(...a),
}));
vi.mock('$lib/utils/appLogExport', () => ({ exportAppLog: vi.fn() }));
vi.mock('$lib/utils/appLogSend', async () => {
  const real =
    await vi.importActual<typeof import('$lib/utils/appLogSend')>('$lib/utils/appLogSend');
  return { ...real, sendAppLog: () => h.send() };
});
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  getAppVersionCheck: () => null,
  isAppUpdateAvailable: () => false,
  refreshAppVersionCheck: vi.fn(),
}));

import { m } from '$lib/paraglide/messages';
import { AppLogSendError } from '$lib/utils/appLogSend';
import SettingsAboutSection from './SettingsAboutSection.svelte';

let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 5; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

async function press(): Promise<void> {
  const target = document.createElement('div');
  document.body.appendChild(target);
  component = mount(SettingsAboutSection, { target });
  flushSync();
  target.querySelector<HTMLButtonElement>('[data-send-log]')!.click();
  await settle();
}

beforeEach(() => {
  h.confirm.mockReset();
  h.send.mockReset();
  h.toast.mockReset();
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('the send-my-log button', () => {
  it('asks first, saying what is sent, that messages are not, and who reads it', async () => {
    h.confirm.mockResolvedValue(false);
    await press();
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.confirm.mock.calls[0][0]).toBe(m.settings_about_log_send_confirm());
    expect(m.settings_about_log_send_confirm()).toMatch(/message/i);
    expect(m.settings_about_log_send_confirm()).toMatch(/30/);
  });

  it('sends nothing when the member declines', async () => {
    h.confirm.mockResolvedValue(false);
    await press();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('sends once confirmed and thanks the member', async () => {
    h.confirm.mockResolvedValue(true);
    h.send.mockResolvedValue(undefined);
    await press();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledWith(m.settings_about_log_send_done(), 'info');
  });

  it.each([
    ['too_large', () => m.settings_about_log_send_too_large()],
    ['rate_limited', () => m.settings_about_log_send_rate_limited()],
    ['transport', () => m.settings_about_log_send_offline()],
    ['refused', () => m.settings_about_log_send_failed()],
  ] as const)('words a %s failure by its type', async (failure, sentence) => {
    h.confirm.mockResolvedValue(true);
    h.send.mockRejectedValue(new AppLogSendError(failure, 'dev text that is never shown'));
    await press();
    expect(h.toast).toHaveBeenCalledWith(sentence(), 'error');
  });
});
