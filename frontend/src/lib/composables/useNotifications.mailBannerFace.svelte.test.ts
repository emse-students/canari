// @vitest-environment happy-dom
/**
 * THE SENDER'S FACE ON AN iPHONE'S NEW-MAIL BANNER (D13, docs/wiki/mail-client.md): the plugin's
 * `attachments`, from the face the page mirrored - never a lookup, and never at the cost of the banner.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const sent: Record<string, unknown>[] = [];
const runtime = vi.hoisted(() => ({ ios: true, refuseAttachments: false }));
const face = vi.hoisted(() => ({
  url: 'file:///cache/notice_faces/avatar_m1-0.jpg' as string | null,
}));

vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(async () => 'granted'),
  sendNotification: vi.fn(async (options: Record<string, unknown>) => {
    // The real plugin returns void and never rejects: the refusal is in the invoke it does not await.
    sent.push(options);
  }),
  removeActive: vi.fn(async () => {}),
  onAction: vi.fn(async () => ({ unregister: () => {} })),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: { options?: Record<string, unknown> }) => {
    if (cmd === 'mail_notice_face') return face.url;
    if (cmd === 'plugin:notification|notify') {
      // The call shape of the plugin's own `sendNotification`: { options: notification }.
      if (runtime.refuseAttachments && args?.options?.attachments) {
        throw new Error('attachment unreadable');
      }
      sent.push(args!.options!);
      return undefined;
    }
    throw new Error(`unexpected ${cmd}`);
  }),
}));
vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => true }));
vi.mock('$lib/utils/appVersion', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/appVersion')>()),
  isAndroidTauriRuntime: () => false,
  isIosTauriRuntime: () => runtime.ios,
}));

import { Log } from '$lib/utils/Log';
import { useNotifications } from './useNotifications.svelte';

const raise = (faceMember?: string) =>
  useNotifications().sendMailNotification({
    notifId: 7,
    tag: 'canari-mail-7',
    title: 'Mail',
    body: 'Sujet',
    faceMember,
    open: () => {},
  });

beforeEach(() => {
  sent.length = 0;
  runtime.ios = true;
  runtime.refuseAttachments = false;
  face.url = 'file:///cache/notice_faces/avatar_m1-0.jpg';
});

describe('a new-mail banner on an iPhone', () => {
  it("attaches the sender's mirrored face when the page already knows the member", async () => {
    expect(await raise('m1')).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].attachments).toEqual([
      { id: 'sender-face', url: 'file:///cache/notice_faces/avatar_m1-0.jpg' },
    ]);
  });

  it('is the plain banner for a stranger, for a member with no mirrored face, and off iOS', async () => {
    await raise(undefined);
    face.url = null;
    await raise('m1');
    face.url = 'file:///x.jpg';
    runtime.ios = false;
    await raise('m1');
    expect(sent).toHaveLength(3);
    for (const banner of sent) expect(banner.attachments).toBeUndefined();
  });

  it('is never lost to a face the system refuses (the native notify rejects): posted plain, and said as an error', async () => {
    runtime.refuseAttachments = true;
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    expect(await raise('m1')).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].attachments).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('NOTIF', expect.stringContaining('posted without it'));
  });
});
