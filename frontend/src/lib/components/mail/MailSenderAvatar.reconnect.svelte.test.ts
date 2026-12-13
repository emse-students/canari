// @vitest-environment happy-dom
/**
 * THE REACTIVE PATH OF A FACE DEFERRED OFFLINE (reviewer, PR 4829): the avatar mounts while the app
 * is offline, the lookup is deferred, and the RECONNECT alone - no manual call - makes the mounted
 * avatar ask again. Both stores are the real ones; only the network, the connectivity store and the
 * viewport are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const net = vi.hoisted(() => ({ senderCalls: 0, gravatarCalls: 0 }));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string) => {
    if (url.includes('mail-senders')) {
      net.senderCalls++;
      return new Response(JSON.stringify({ senders: {} }), { status: 200 });
    }
    net.gravatarCalls++;
    return new Response(null, { status: 404 });
  }),
}));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => '', deliveryUrl: () => '' }));
vi.mock('$lib/utils/sharedCache', () => ({ registerPerReaderCache: () => undefined }));
vi.mock('$lib/users/blocks', () => ({ onBlocksChanged: () => () => undefined }));
const link = vi.hoisted(() => ({ offline: true, reconnect: [] as Array<() => void> }));
vi.mock('$lib/stores/connectivity.svelte', () => ({
  connectivity: {
    get isOffline() {
      return link.offline;
    },
    onReconnect: (f: () => void) => {
      link.reconnect.push(f);
      return () => undefined;
    },
  },
}));
vi.mock('$lib/mail/mailGravatarSwitch.svelte', () => ({ mailGravatarWanted: () => true }));
vi.mock('$lib/mail/mailClient.svelte', () => ({
  currentMailClient: () => ({ userId: 'reader-1' }),
}));
vi.mock('$lib/actions/nearViewport', () => ({
  nearViewport: (_node: HTMLElement, options: { onnear: () => void }) => {
    options.onnear();
    return { destroy: () => undefined };
  },
}));
vi.mock('$lib/components/shared/Avatar.svelte', async () => ({
  default: (await import('../reels/AvatarStub.test-helper.svelte')).default,
}));

import { forgetMailGravatarFaces } from '$lib/mail/mailGravatarFaces.svelte';
import { forgetMailSenderFaces } from '$lib/mail/mailSenderFaces.svelte';
import MailSenderAvatar from './MailSenderAvatar.svelte';

const mounted: (() => void)[] = [];
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
function render(address: string): void {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailSenderAvatar, {
    target,
    props: { address, name: 'Jane Doe', seed: 'c', class: 'h-11 w-11' },
  });
  mounted.push(() => void unmount(app));
  flushSync();
}

beforeEach(() => {
  forgetMailSenderFaces();
  forgetMailGravatarFaces();
  net.senderCalls = 0;
  net.gravatarCalls = 0;
  link.offline = true;
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

describe('a face deferred offline, on the mounted avatar', () => {
  it('a school sender asks Canari again when connectivity returns, with no manual call', async () => {
    render('jane.doe@etu.emse.fr');
    await settle();
    expect(net.senderCalls).toBe(0);
    link.offline = false;
    for (const f of link.reconnect) f();
    await settle();
    expect(net.senderCalls).toBe(1);
  });

  it('an outside sender asks its Gravatar again when connectivity returns, with no manual call', async () => {
    render('jane@example.org');
    await settle();
    expect(net.gravatarCalls).toBe(0);
    link.offline = false;
    for (const f of link.reconnect) f();
    await settle();
    expect(net.gravatarCalls).toBe(1);
  });
});
