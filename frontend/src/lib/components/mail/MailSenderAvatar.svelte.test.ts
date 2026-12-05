// @vitest-environment happy-dom
/**
 * A MAIL SENDER'S FACE (docs/wiki/mail-client.md, D13): the shared Avatar of the member the address
 * belongs to, the initials for anyone else and while the answer is out - and it asks when unknown.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const faces = vi.hoisted(() => ({
  members: new Map<string, string | null>(),
  wanted: [] as Array<string | null>,
}));
vi.mock('$lib/mail/mailSenderFaces.svelte', () => ({
  canariSenderOf: (address: string | null) => (address ? faces.members.get(address) : null),
  wantCanariSender: (address: string | null) => faces.wanted.push(address),
}));
vi.mock('$lib/components/shared/Avatar.svelte', async () => ({
  default: (await import('../reels/AvatarStub.test-helper.svelte')).default,
}));

import MailSenderAvatar from './MailSenderAvatar.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  faces.members.clear();
  faces.wanted = [];
});

function render(address: string | null): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailSenderAvatar, {
    target,
    props: { address, name: 'Jane Doe', seed: 'conv-1', class: 'h-11 w-11 rounded-full' },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('MailSenderAvatar', () => {
  it("draws the member's Avatar when the address belongs to one", () => {
    faces.members.set('jane.doe@etu.emse.fr', 'member-1');
    const el = render('jane.doe@etu.emse.fr');
    expect(el.querySelector('[data-mail-sender-member]')).not.toBeNull();
    expect(el.querySelector('[data-avatar-stub]')?.getAttribute('data-avatar-stub')).toBe(
      'member-1'
    );
    expect(faces.wanted).toEqual([]);
  });

  it('draws the initials while unknown, and asks', () => {
    const el = render('jane.doe@etu.emse.fr');
    expect(el.querySelector('[data-mail-sender-member]')).toBeNull();
    expect(el.textContent).toContain('JD');
    expect(faces.wanted).toEqual(['jane.doe@etu.emse.fr']);
  });

  it('draws the initials for someone who is no member, and asks nothing', () => {
    faces.members.set('x@etu.emse.fr', null);
    const el = render('x@etu.emse.fr');
    expect(el.querySelector('[data-mail-sender-member]')).toBeNull();
    expect(faces.wanted).toEqual([]);
  });
});
