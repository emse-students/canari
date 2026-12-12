// @vitest-environment happy-dom
/**
 * The way back once the start-up prompt has ended: shown only in the app and only while the OS has the
 * permission off; after an OS refusal the button says it opens the system settings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const svc = vi.hoisted(() => ({
  granted: false,
  read: (async () => false) as () => Promise<boolean>,
  ask: vi.fn(async () => false),
}));
const fg = vi.hoisted(() => ({ cb: null as null | ((foreground: boolean) => void) }));
vi.mock('$lib/utils/appForeground', () => ({
  onAppForegroundChange: (cb: (foreground: boolean) => void) => {
    fg.cb = cb;
    return () => {
      fg.cb = null;
    };
  },
}));
vi.mock('$lib/services/PushNotificationService', () => ({
  pushPermissionGranted: () => svc.read(),
  askPushPermissionFromSettings: svc.ask,
}));
const tauri = vi.hoisted(() => ({ on: true }));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => tauri.on }));

import { m } from '$lib/paraglide/messages';
import PushPermissionSetting from './PushPermissionSetting.svelte';

const root = () => document.querySelector('[data-push-permission]');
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
  svc.read = async () => svc.granted;
  tauri.on = true;
  svc.ask.mockClear();
  fg.cb = null;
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
    expect(root()?.getAttribute('data-denied')).toBe('true');
  });

  it('says so from the start when the OS already refused', async () => {
    localStorage.setItem('canari.notificationPromptShown', '1');
    await show();
    expect(root()?.getAttribute('data-denied')).toBe('true');
  });

  it('shows the one short line, not an explanation', async () => {
    await show();
    expect(root()!.querySelector('p')!.textContent).toBe(m.settings_push_permission_hint());
    expect(m.settings_push_permission_hint().length).toBeLessThan(50);
  });

  it('re-reads the permission when the app returns to the foreground', async () => {
    await show();
    expect(root()).not.toBeNull();
    svc.granted = true;
    fg.cb?.(false);
    await settle();
    expect(root()).not.toBeNull();
    fg.cb?.(true);
    await settle();
    expect(root()).toBeNull();
  });

  it('lets the newest read win when an older one resolves last', async () => {
    const pending: Array<(v: boolean) => void> = [];
    svc.read = () => new Promise<boolean>((r) => pending.push(r));
    await show();
    fg.cb?.(true);
    await settle();
    expect(pending).toHaveLength(2);
    pending[1](true);
    await settle();
    pending[0](false);
    await settle();
    expect(root()).toBeNull();
  });

  it('unsubscribes the foreground listener when destroyed', async () => {
    await show();
    expect(fg.cb).not.toBeNull();
    unmount(component!);
    component = null;
    expect(fg.cb).toBeNull();
  });
});
