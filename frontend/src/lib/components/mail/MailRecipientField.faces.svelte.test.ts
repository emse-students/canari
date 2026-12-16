// @vitest-environment happy-dom
/**
 * THE FACES OF THE RECIPIENT FIELD (docs/wiki/mail-client.md, D13): a directory suggestion and a chip
 * draw the same face as the rest of Mail - the Canari photo of a member, else the initials.
 * The sender resolvers are real; only the network and the avatar are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { DirectoryMatch, MailAddress } from '$lib/mail/mailTypes';

const net = vi.hoisted(() => ({
  calls: [] as string[][],
  members: {} as Record<string, string>,
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (_url: string, init: RequestInit) => {
    const { addresses } = JSON.parse(String(init.body)) as { addresses: string[] };
    net.calls.push(addresses);
    const senders: Record<string, string> = {};
    for (const a of addresses) if (net.members[a]) senders[a] = net.members[a];
    return new Response(JSON.stringify({ senders }), { status: 200 });
  }),
}));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => '' }));
vi.mock('$lib/stores/connectivity.svelte', () => ({
  connectivity: { isOffline: false, onReconnect: () => () => undefined },
}));
vi.mock('$lib/users/blocks', () => ({ onBlocksChanged: () => () => undefined }));
vi.mock('$lib/utils/sharedCache', () => ({ registerPerReaderCache: () => undefined }));
vi.mock('$lib/mail/mailGravatarFaces.svelte', () => ({
  gravatarFaceOf: () => null,
  wantGravatar: () => undefined,
  gravatarRetryEpoch: () => 0,
}));
vi.mock('$lib/mail/mailGravatarSwitch.svelte', () => ({ mailGravatarWanted: () => false }));
vi.mock('$lib/mail/mailClient.svelte', () => ({ currentMailClient: () => ({ userId: 'me' }) }));
vi.mock('$lib/mail/mailErrors', () => ({
  classifyMailFailure: () => ({ kind: 'unknown' }),
}));
vi.mock('$lib/actions/nearViewport', () => ({
  nearViewport: () => ({ destroy: () => undefined }),
}));
vi.mock('$lib/components/shared/Avatar.svelte', async () => ({
  default: (await import('../reels/AvatarStub.test-helper.svelte')).default,
}));

import MailRecipientField from './MailRecipientField.svelte';
import { forgetMailSenderFaces } from '$lib/mail/mailSenderFaces.svelte';

const JEANNE = {
  address: 'jeanne.dupont@etu.emse.fr',
  name: 'Jeanne Dupont',
  source: 'directory' as const,
};
const JEAN = {
  address: 'jean.martin@etu.emse.fr',
  name: 'Jean Martin',
  source: 'directory' as const,
};
const OUTSIDE = {
  address: 'jeanne@example.com',
  name: 'Jeanne Autre',
  source: 'directory' as const,
};

const mounted: (() => void)[] = [];
beforeEach(() => {
  net.calls = [];
  net.members = {};
  forgetMailSenderFaces();
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

function render(
  directory: (q: string) => Promise<DirectoryMatch[]>,
  recipients: MailAddress[] = []
) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailRecipientField, {
    target,
    props: { label: 'A', id: 'to', recipients, api: { directory } },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  const type = async (value: string) => {
    const input = target.querySelector('input')!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  return { target, type };
}

describe('MailRecipientField faces', () => {
  it("a suggestion whose address belongs to a member draws the member's face", async () => {
    net.members[JEANNE.address] = 'member-jeanne';
    const { target, type } = render(async () => [JEANNE, OUTSIDE]);
    await type('jeanne');
    const rows = target.querySelectorAll('[role="option"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('[data-avatar-stub]')?.getAttribute('data-avatar-stub')).toBe(
      'member-jeanne'
    );
    expect(rows[0].textContent).not.toContain('JD');
  });

  it('an unknown address draws the initials, never an empty box', async () => {
    const { target, type } = render(async () => [JEANNE, OUTSIDE]);
    await type('jeanne');
    const rows = target.querySelectorAll('[role="option"]');
    expect(rows[0].querySelector('[data-avatar-stub]')).toBeNull();
    expect(rows[0].textContent).toContain('JD');
    expect(rows[1].textContent).toContain('JA');
  });

  it("a chosen recipient's chip draws the member's face", async () => {
    net.members[JEANNE.address] = 'member-jeanne';
    const { target } = render(async () => [], [JEANNE]);
    await settle();
    const chip = target.querySelector('[data-mail-chip]')!;
    expect(chip.querySelector('[data-avatar-stub]')?.getAttribute('data-avatar-stub')).toBe(
      'member-jeanne'
    );
  });

  it('a typed query costs one batched lookup per answer, only for addresses not yet held', async () => {
    const answers: Record<string, DirectoryMatch[]> = {
      je: [JEANNE, JEAN, OUTSIDE],
      jea: [JEANNE, JEAN, OUTSIDE],
      jean: [JEAN, JEANNE, OUTSIDE],
    };
    const { type } = render(async (q) => answers[q]);
    await type('je');
    await type('jea');
    await type('jean');
    // Three rows in the first burst: ONE request naming the two school addresses (the outside
    // address never leaves the device); the next answers hold the same rows and ask nothing.
    expect(net.calls).toHaveLength(1);
    expect([...net.calls[0]].sort()).toEqual([JEAN.address, JEANNE.address]);
  });
});
