// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ android: false, tauri: false }));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => runtime.android,
  isIosTauriRuntime: () => false,
}));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => runtime.tauri }));
vi.mock('$lib/composables/useNotifications.svelte', () => ({
  NOTIFICATION_ICON: 'ic_notification',
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
type Raised = { notifId: number; tag: string; title: string; body: string; open: () => void };
const builder = vi.hoisted(() => ({ raised: [] as unknown[], allowed: true }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalNotifs: {
    sendMailNotification: async (n: unknown) => {
      order.calls.push('send');
      if (!builder.allowed) return false;
      builder.raised.push(n);
      return true;
    },
  },
}));
const faces = vi.hoisted(() => ({
  members: new Map<string, string>(),
  asked: [] as string[][],
}));
vi.mock('./mailSenderFaces.svelte', () => ({
  canariSenderOf: (address: string | null | undefined) =>
    (address && faces.members.get(address)) ?? null,
  // Present only so a regression that asks per arrival is SEEN by the tests below.
  askCanariSenders: async (addresses: readonly string[]) => {
    faces.asked.push([...addresses]);
  },
  wantCanariSender: (address: string) => {
    faces.asked.push([address]);
  },
}));
vi.mock('$lib/utils/avatarUrl', () => ({ avatarUrl: (id: string) => `/api/users/${id}/avatar` }));
const order = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(async () => 'granted'),
  sendNotification: vi.fn(),
  removeActive: vi.fn(async () => undefined),
}));

import { MAX_SINGLE_NOTICES, mailNotice, postMailNotices, takeDownMailNotices } from './mailNotify';
import type { NewMail } from './mailWatcher';

/**
 * What a new-mail notification says (lot 4): the sender and the subject in Paraglide words, never the
 * body; a lock-screen version that says neither; and a tap that opens the message's conversation.
 */

const mail = (over: Partial<NewMail> = {}): NewMail => ({
  id: '11515',
  conversationId: '-11515',
  from: { address: 'prof@emse.fr', name: 'La Prof' },
  subject: 'Examen de jeudi',
  date: 0,
  ...over,
});

beforeEach(() => {
  runtime.android = false;
  runtime.tauri = false;
  builder.raised = [];
  builder.allowed = true;
  faces.members.clear();
  faces.asked = [];
  order.calls = [];
});
afterEach(() => {
  delete (window as unknown as { canariMail?: unknown }).canariMail;
  vi.unstubAllGlobals();
});

describe('mailNotice', () => {
  it('is the sender and the subject, and opens the conversation', () => {
    expect(mailNotice(mail())).toEqual({
      itemId: 11515,
      title: 'La Prof',
      body: 'Examen de jeudi',
      publicTitle: 'Nouveau mail',
      route: '/mail/-11515',
      link: 'fr.emse.canari://mail/-11515',
      senderMember: null,
    });
  });

  it('the lock-screen version names neither the sender nor the subject', () => {
    const notice = mailNotice(mail())!;
    expect(notice.publicTitle).not.toContain('Prof');
    expect(notice.publicTitle).not.toContain('Examen');
  });

  it('falls back to the address, then to "unknown", and to "(sans objet)"', () => {
    expect(mailNotice(mail({ from: { address: 'a@emse.fr', name: null } }))!.title).toBe(
      'a@emse.fr'
    );
    expect(mailNotice(mail({ from: null }))!.title).toBe('Expéditeur inconnu');
    expect(mailNotice(mail({ subject: '  ' }))!.body).toBe('(sans objet)');
  });

  it('a message with no conversation opens the inbox; an id of another mailbox is never shown', () => {
    expect(mailNotice(mail({ conversationId: null }))).toMatchObject({
      route: '/mail',
      link: 'fr.emse.canari://mail',
    });
    expect(mailNotice(mail({ id: 'acct:12' }))).toBeNull();
  });
});

describe('postMailNotices', () => {
  it('on Android, hands each notice to the native builder - never the plugin', async () => {
    runtime.android = true;
    runtime.tauri = true;
    const postMessage = vi.fn();
    (window as unknown as { canariMail: unknown }).canariMail = { postMessage };
    const plugin = await import('@tauri-apps/plugin-notification');
    await postMailNotices('u1', [mail(), mail({ id: '11516', conversationId: '-11516' })]);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(JSON.parse(postMessage.mock.calls[0][0])).toEqual({
      op: 'notify',
      itemId: 11515,
      title: 'La Prof',
      body: 'Examen de jeudi',
      publicTitle: 'Nouveau mail',
      link: 'fr.emse.canari://mail/-11515',
    });
    expect(plugin.sendNotification).not.toHaveBeenCalled();
  });

  it('on Android, the notice names the member ONLY when the page already holds the answer', async () => {
    runtime.android = true;
    runtime.tauri = true;
    const postMessage = vi.fn();
    (window as unknown as { canariMail: unknown }).canariMail = { postMessage };
    faces.members.set('prof@emse.fr', 'member-prof');
    await postMailNotices('u1', [
      mail(),
      mail({ id: '11516', conversationId: '-11516', from: { address: 'x@emse.fr', name: 'X' } }),
    ]);
    expect(JSON.parse(postMessage.mock.calls[0][0]).memberId).toBe('member-prof');
    expect(JSON.parse(postMessage.mock.calls[1][0])).not.toHaveProperty('memberId');
    expect(faces.asked).toEqual([]);
  });

  it('on iOS and the desktop, the banner carries the member for its attachment, never a lookup', async () => {
    runtime.tauri = true;
    faces.members.set('prof@emse.fr', 'member-prof');
    await postMailNotices('u1', [mail()]);
    expect(builder.raised[0]).toMatchObject({ faceMember: 'member-prof' });
    expect(faces.asked).toEqual([]);
  });

  it(`beyond ${MAX_SINGLE_NOTICES} mails, ONE summary says how many and opens the inbox`, async () => {
    const flood = Array.from({ length: MAX_SINGLE_NOTICES + 1 }, (_, i) =>
      mail({ id: String(200 + i), conversationId: `-${200 + i}` })
    );
    await postMailNotices('u1', flood);
    const raised = builder.raised as Raised[];
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({
      tag: 'canari-mail-summary',
      title: `${MAX_SINGLE_NOTICES + 1} nouveaux mails`,
      body: 'Dans ta boîte de réception',
    });
    raised[0].open();
    expect(nav.goto).toHaveBeenCalledWith(expect.stringMatching(/(^|\/)mail$/));
    // Exactly the cap is still one notice each.
    builder.raised = [];
    await postMailNotices('u1', flood.slice(0, MAX_SINGLE_NOTICES));
    expect(builder.raised).toHaveLength(MAX_SINGLE_NOTICES);
  });

  it('on Android, the summary goes to the native builder as one op', async () => {
    runtime.android = true;
    runtime.tauri = true;
    const postMessage = vi.fn();
    (window as unknown as { canariMail: unknown }).canariMail = { postMessage };
    const flood = Array.from({ length: MAX_SINGLE_NOTICES + 2 }, (_, i) =>
      mail({ id: String(300 + i) })
    );
    await postMailNotices('u1', flood);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(JSON.parse(postMessage.mock.calls[0][0])).toEqual({
      op: 'summary',
      count: MAX_SINGLE_NOTICES + 2,
      title: `${MAX_SINGLE_NOTICES + 2} nouveaux mails`,
      body: 'Dans ta boîte de réception',
      publicTitle: 'Nouveau mail',
      link: 'fr.emse.canari://mail',
    });
  });

  it('elsewhere, the ONE banner builder raises it, keyed by the message, and a tap opens its thread', async () => {
    const { stableNotifId } = await import('$lib/utils/stableNotifId');
    await postMailNotices('u1', [mail()]);
    const [raised] = builder.raised as Raised[];
    expect(raised).toMatchObject({
      notifId: stableNotifId('mail:u1:11515'),
      tag: 'canari-mail-11515',
      // It says it is a mail: a bare sender is indistinguishable from a chat message's banner.
      title: 'Mail de La Prof',
      body: 'Examen de jeudi',
    });
    raised.open();
    expect(nav.goto).toHaveBeenCalledWith(expect.stringMatching(/mail\/-11515$/));
  });

  it('on the web, the banner carries the face of a sender this page already knows (D13)', async () => {
    faces.members.set('prof@emse.fr', 'member-1');
    await postMailNotices('u1', [
      mail(),
      mail({ id: '11516', from: { address: 'x@gmail.com', name: 'X' } }),
    ]);
    const [first, second] = builder.raised as Array<Raised & { icon?: string }>;
    expect(first.icon).toBe('/api/users/member-1/avatar');
    expect(second.icon).toBeUndefined();
  });

  it('a new mail asks the server nothing: an unknown sender keeps the plain banner', async () => {
    await postMailNotices('u1', [
      mail({ id: '11517', from: { address: 'new@etu.emse.fr', name: 'N' } }),
    ]);
    expect(faces.asked).toEqual([]);
    expect((builder.raised[0] as Raised & { icon?: string }).icon).toBeUndefined();
  });

  it('nothing raised without the permission, and the next mail is still tried', async () => {
    builder.allowed = false;
    await postMailNotices('u1', [mail(), mail({ id: '11516' })]);
    expect(builder.raised).toEqual([]);
  });
});

describe('the list and the take-down (iOS)', () => {
  it('the list is awaited BEFORE the banner is sent, with the plan of what is posted', async () => {
    runtime.tauri = true;
    const list = vi.fn(async (plan: unknown) => {
      // Still listing when the post would start: the post must wait for it.
      await Promise.resolve();
      order.calls.push(`list ${JSON.stringify(plan)}`);
    });
    await postMailNotices('u1', [mail(), mail({ id: '11516' })], list);
    expect(order.calls).toEqual(['list {"kind":"single","ids":[11515,11516]}', 'send', 'send']);
  });

  it('nothing is listed nor posted when the notification permission is not granted', async () => {
    runtime.tauri = true;
    const plugin = await import('@tauri-apps/plugin-notification');
    vi.mocked(plugin.isPermissionGranted).mockResolvedValueOnce(false);
    const list = vi.fn(async () => undefined);
    await postMailNotices('u1', [mail()], list);
    expect(list).not.toHaveBeenCalled();
    expect(order.calls).toEqual([]);
  });

  it('the take-down removes exactly the ids the notices were posted under, per account', async () => {
    runtime.tauri = true;
    const plugin = await import('@tauri-apps/plugin-notification');
    const flood = Array.from({ length: MAX_SINGLE_NOTICES + 1 }, (_, i) =>
      mail({ id: String(200 + i) })
    );
    await postMailNotices('u1', [mail(), mail({ id: '11516' })]);
    await postMailNotices('u1', flood);
    const posted = (builder.raised as Raised[]).map((r) => r.notifId);
    expect(await takeDownMailNotices('u1', [11515, 11516], true)).toBe(true);
    expect(vi.mocked(plugin.removeActive).mock.calls.at(-1)![0]).toEqual(
      posted.map((id) => ({ id }))
    );
    // Another account's same item id is another notice.
    await takeDownMailNotices('u2', [11515], false);
    expect(vi.mocked(plugin.removeActive).mock.calls.at(-1)![0]).not.toEqual([{ id: posted[0] }]);
  });

  it('an empty take-down never reaches the plugin', async () => {
    const plugin = await import('@tauri-apps/plugin-notification');
    vi.mocked(plugin.removeActive).mockClear();
    expect(await takeDownMailNotices('u1', [], false)).toBe(false);
    expect(plugin.removeActive).not.toHaveBeenCalled();
  });

  it('a take-down the plugin refused says so: the list keeps the ids', async () => {
    const plugin = await import('@tauri-apps/plugin-notification');
    vi.mocked(plugin.removeActive).mockRejectedValueOnce(new Error('no'));
    expect(await takeDownMailNotices('u1', [1], false)).toBe(false);
  });
});
