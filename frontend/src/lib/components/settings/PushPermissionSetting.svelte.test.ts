// @vitest-environment happy-dom
/**
 * The way back once the start-up prompt has ended: shown only in the app and only while the OS has the
 * permission off; after an OS refusal the button says it opens the system settings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const svc = vi.hoisted(() => ({
  granted: false,
  ask: vi.fn(async () => false),
}));
vi.mock('$lib/services/PushNotificationService', () => ({
  pushPermissionGranted: async () => svc.granted,
  askPushPermissionFromSettings: svc.ask,
}));
const tauri = vi.hoisted(() => ({ on: true }));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => tauri.on }));

import { m } from '$lib/paraglide/messages';
import PushPermissionSetting from './PushPermissionSetting.svelte';

let component: ReturnType<typeof mount> | null = null;
async function settle() {
  for (let i = 0; i < 5; i++) {
    await tick();
    flushSync();
  }
}
async function show() {
  component = mount(PushPermissionSetting, { target: document.body });
  await settle();
}

beforeEach(() => {
  svc.granted = false;
  tauri.on = true;
  svc.ask.mockClear();
  localStorage.clear();
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('PushPermissionSetting', () => {
  it('is absent outside the app', async () => {
    tauri.on = false;
    await show();
    expect(document.querySelector('[data-push-permission]')).toBeNull();
  });

  it('is hidden when the permission is granted', async () => {
    svc.granted = true;
    await show();
    expect(document.querySelector('[data-push-permission]')).toBeNull();
  });

  it('asks on the first press, then offers the system settings once refused', async () => {
    await show();
    const button = () =>
      document.querySelector<HTMLButtonElement>('[data-push-permission] button')!;
    expect(button().textContent).toContain(m.settings_push_permission_button());
    button().click();
    await settle();
    expect(svc.ask).toHaveBeenCalledTimes(1);
    expect(button().textContent).toContain(m.settings_push_permission_open_settings_button());
  });

  it('says so from the start when the OS already refused', async () => {
    localStorage.setItem('canari.notificationPromptShown', '1');
    await show();
    expect(document.querySelector('[data-push-permission] button')!.textContent).toContain(
      m.settings_push_permission_open_settings_button()
    );
  });
});
