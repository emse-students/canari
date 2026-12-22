// @vitest-environment happy-dom
/**
 * THE ONE-TIME MIGALLERY INVITATION CARD: drawn only when the server owes it, "Activer" turns the
 * category on and records the answer, "Non merci" records the answer and touches no preference, and a
 * failed save keeps the card (nothing recorded) so the person can try again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { flushMacrotask } from '../../../test/flush';

const hoisted = vi.hoisted(() => ({
  socialRequest: vi.fn(),
  setPushEnabled: vi.fn(),
  permissionGranted: vi.fn(async () => true),
  askPermission: vi.fn(async () => true),
  tauri: vi.fn(() => false),
}));

vi.mock('$lib/posts/api', () => ({ socialRequest: hoisted.socialRequest }));
vi.mock('$lib/stores/notificationPreferences.svelte', () => ({
  notificationPreferences: { setPushEnabled: hoisted.setPushEnabled },
}));
vi.mock('$lib/services/PushNotificationService', () => ({
  pushPermissionGranted: hoisted.permissionGranted,
  askPushPermissionFromSettings: hoisted.askPermission,
}));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: hoisted.tauri }));

import GalleryInvitationCard from './GalleryInvitationCard.svelte';

let host: HTMLElement;
let card: ReturnType<typeof mount> | undefined;

const open = async (invite: boolean) => {
  hoisted.socialRequest.mockImplementation(async (path: string) =>
    path.endsWith('/answer') ? { ok: true } : { invite }
  );
  card = mount(GalleryInvitationCard, { target: host });
  await flushMacrotask();
  flushSync();
};
const click = async (selector: string) => {
  host.querySelector<HTMLButtonElement>(selector)!.click();
  await flushMacrotask();
  flushSync();
};
const answers = () =>
  hoisted.socialRequest.mock.calls.filter(([path]) => String(path).endsWith('/answer'));

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  for (const f of Object.values(hoisted)) f.mockClear();
  hoisted.setPushEnabled.mockResolvedValue(true);
  hoisted.tauri.mockReturnValue(false);
});
afterEach(() => {
  if (card) unmount(card);
  card = undefined;
  host.remove();
});

describe('GalleryInvitationCard', () => {
  it('draws nothing when the server owes no invitation', async () => {
    await open(false);
    expect(host.querySelector('[data-gallery-invitation]')).toBeNull();
  });

  it('draws nothing, and does not throw, when the status read fails', async () => {
    hoisted.socialRequest.mockRejectedValue(new Error('down'));
    card = mount(GalleryInvitationCard, { target: host });
    await flushMacrotask();
    flushSync();
    expect(host.querySelector('[data-gallery-invitation]')).toBeNull();
  });

  it('"Activer" turns the gallery push on, then records the answer once, and the card leaves', async () => {
    await open(true);
    expect(host.querySelector('[data-gallery-invitation]')).not.toBeNull();
    await click('[data-gallery-invitation-accept]');
    expect(hoisted.setPushEnabled).toHaveBeenCalledWith('gallery', true);
    expect(answers()).toHaveLength(1);
    expect(host.querySelector('[data-gallery-invitation]')).toBeNull();
  });

  it('in the app, "Activer" asks the OS for the permission when it is not granted yet', async () => {
    hoisted.tauri.mockReturnValue(true);
    hoisted.permissionGranted.mockResolvedValueOnce(false);
    await open(true);
    await click('[data-gallery-invitation-accept]');
    expect(hoisted.askPermission).toHaveBeenCalledTimes(1);
  });

  it('"Non merci" records the answer and changes no preference', async () => {
    await open(true);
    await click('[data-gallery-invitation-decline]');
    expect(hoisted.setPushEnabled).not.toHaveBeenCalled();
    expect(answers()).toHaveLength(1);
    expect(host.querySelector('[data-gallery-invitation]')).toBeNull();
  });

  it('a preference that was not saved records no answer and keeps the card, with the error', async () => {
    hoisted.setPushEnabled.mockResolvedValue(false);
    await open(true);
    await click('[data-gallery-invitation-accept]');
    expect(answers()).toHaveLength(0);
    expect(host.querySelector('[data-gallery-invitation]')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('an answer the server did not record keeps the card', async () => {
    await open(true);
    hoisted.socialRequest.mockRejectedValue(new Error('503'));
    await click('[data-gallery-invitation-decline]');
    expect(host.querySelector('[data-gallery-invitation]')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });
});
