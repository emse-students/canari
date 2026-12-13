// @vitest-environment happy-dom
/**
 * A MAIL SENDER'S FACE (docs/wiki/mail-client.md, D13 then D14), in this order: the shared Avatar of
 * the member the address belongs to; else, once Canari said "no member" and while the reader's
 * switch is on, the sender's Gravatar laid over the initials; else the initials. It asks Canari when
 * unknown, and Gravatar only after Canari answered.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const faces = vi.hoisted(() => ({
  members: new Map<string, string | null | false>(),
  wanted: [] as Array<string | null>,
  gravatars: new Map<string, string | null>(),
  gravatarWanted: [] as Array<string | null>,
  gravatarOn: true,
}));
vi.mock('$lib/mail/mailSenderFaces.svelte', () => ({
  canariSenderOf: (address: string | null) => (address ? faces.members.get(address) : null),
  wantCanariSender: (address: string | null) => faces.wanted.push(address),
  senderRetryEpoch: () => 0,
}));
vi.mock('$lib/mail/mailGravatarFaces.svelte', () => ({
  gravatarFaceOf: (address: string | null) => (address ? faces.gravatars.get(address) : null),
  wantGravatar: (address: string | null) => faces.gravatarWanted.push(address),
  gravatarRetryEpoch: () => 0,
}));
vi.mock('$lib/mail/mailGravatarSwitch.svelte', () => ({
  mailGravatarWanted: () => faces.gravatarOn,
}));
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

import MailSenderAvatar from './MailSenderAvatar.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  faces.members.clear();
  faces.wanted = [];
  faces.gravatars.clear();
  faces.gravatarWanted = [];
  faces.gravatarOn = true;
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
  it("draws the member's Avatar when the address belongs to one, and asks Gravatar nothing", () => {
    faces.members.set('jane.doe@etu.emse.fr', 'member-1');
    faces.gravatars.set('jane.doe@etu.emse.fr', 'blob:should-not-show');
    const el = render('jane.doe@etu.emse.fr');
    expect(el.querySelector('[data-mail-sender-member]')).not.toBeNull();
    expect(el.querySelector('[data-avatar-stub]')?.getAttribute('data-avatar-stub')).toBe(
      'member-1'
    );
    expect(el.querySelector('[data-mail-sender-gravatar]')).toBeNull();
    expect(faces.wanted).toEqual([]);
    expect(faces.gravatarWanted).toEqual([]);
  });

  it('draws the initials while Canari has not answered, asks Canari, and not Gravatar yet', () => {
    const el = render('jane.doe@etu.emse.fr');
    expect(el.querySelector('[data-mail-sender-member]')).toBeNull();
    expect(el.textContent).toContain('JD');
    expect(faces.wanted).toEqual(['jane.doe@etu.emse.fr']);
    expect(faces.gravatarWanted).toEqual([]);
  });

  it('asks Gravatar for a known non-member, and draws the initials meanwhile', () => {
    faces.members.set('x@example.com', null);
    const el = render('x@example.com');
    expect(el.textContent).toContain('JD');
    expect(el.querySelector('[data-mail-sender-gravatar]')).toBeNull();
    expect(faces.wanted).toEqual([]);
    expect(faces.gravatarWanted).toEqual(['x@example.com']);
  });

  it("lays a non-member's Gravatar over the initials, in the same box", () => {
    faces.members.set('x@example.com', null);
    faces.gravatars.set('x@example.com', 'blob:face');
    const el = render('x@example.com');
    const img = el.querySelector<HTMLImageElement>('[data-mail-sender-gravatar]');
    expect(img?.getAttribute('src')).toBe('blob:face');
    expect(img?.getAttribute('loading')).toBe('lazy');
    expect(img?.className).toContain('absolute');
    // The initials stay underneath: nothing moves when the photo lands.
    expect(el.textContent).toContain('JD');
    expect(faces.gravatarWanted).toEqual([]);
  });

  it('draws the initials for a non-member without a Gravatar, and asks nothing more', () => {
    faces.members.set('x@example.com', null);
    faces.gravatars.set('x@example.com', null);
    const el = render('x@example.com');
    expect(el.querySelector('[data-mail-sender-gravatar]')).toBeNull();
    expect(el.textContent).toContain('JD');
    expect(faces.gravatarWanted).toEqual([]);
  });

  it('asks Gravatar NOTHING when Canari cannot tell (false): unknown is not "no member"', () => {
    faces.members.set('x@etu.emse.fr', false);
    faces.gravatars.set('x@etu.emse.fr', 'blob:should-not-show');
    const el = render('x@etu.emse.fr');
    expect(el.querySelector('[data-mail-sender-member]')).toBeNull();
    expect(el.querySelector('[data-mail-sender-gravatar]')).toBeNull();
    expect(el.textContent).toContain('JD');
    expect(faces.wanted).toEqual([]);
    expect(faces.gravatarWanted).toEqual([]);
  });

  it('asks Gravatar NOTHING for a school address Canari answered "no member" (D14, 2026-12-05)', () => {
    faces.members.set('x@etu.emse.fr', null);
    faces.gravatars.set('x@etu.emse.fr', 'blob:should-not-show');
    const el = render('x@etu.emse.fr');
    expect(el.querySelector('[data-mail-sender-gravatar]')).toBeNull();
    expect(el.textContent).toContain('JD');
    expect(faces.gravatarWanted).toEqual([]);
  });

  it('with the switch off, draws the initials and asks Gravatar nothing', () => {
    faces.gravatarOn = false;
    faces.members.set('x@example.com', null);
    faces.gravatars.set('x@example.com', 'blob:face');
    const el = render('x@example.com');
    expect(el.querySelector('[data-mail-sender-gravatar]')).toBeNull();
    expect(faces.gravatarWanted).toEqual([]);
  });
});
