// @vitest-environment happy-dom
/** THE REACTION CHIPS UNDER A MESSAGE: one per emoji, who named, own reaction read "Me", none when empty. */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import MailReactionChips from './MailReactionChips.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render(
  chips: { emoji: string | null; from: { address: string; name: string | null }[] }[]
) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailReactionChips, { target, props: { chips, self: ['me@example.org'] } });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('MailReactionChips', () => {
  it('draws nothing without a reaction', () => {
    expect(render([]).querySelector('[data-mail-reactions]')).toBeNull();
  });
  it('draws a chip per emoji with who reacted, and reads the account as "Me"', () => {
    const target = render([
      {
        emoji: '\u{1F44D}',
        from: [
          { address: 'bob@example.com', name: 'Bob Sample' },
          { address: 'me@example.org', name: null },
        ],
      },
    ]);
    const chips = target.querySelectorAll('[data-mail-reaction]');
    expect(chips).toHaveLength(1);
    expect(chips[0]!.textContent).toContain('\u{1F44D}');
    expect(chips[0]!.textContent).toContain(m.mail_sender_me());
    expect(chips[0]!.getAttribute('aria-label')).toBe(
      m.mail_reaction_label({ names: `Bob Sample, ${m.mail_sender_me()}`, emoji: '\u{1F44D}' })
    );
  });
  it('labels a reaction with no emoji generically', () => {
    const target = render([
      { emoji: null, from: [{ address: 'bob@example.com', name: 'Bob Sample' }] },
    ]);
    expect(target.querySelector('[data-mail-reaction]')!.getAttribute('aria-label')).toBe(
      m.mail_reaction_label_generic({ names: 'Bob Sample' })
    );
  });
  it('reads the account\'s own reaction "You reacted", not "me reacted"', () => {
    const target = render([
      { emoji: '\u{1F44D}', from: [{ address: 'me@example.org', name: null }] },
    ]);
    expect(target.querySelector('[data-mail-reaction]')!.getAttribute('aria-label')).toBe(
      m.mail_reaction_label_self({ emoji: '\u{1F44D}' })
    );
  });
  it('draws an emoji-only run for a folded row (compact), with no list', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = mount(MailReactionChips, {
      target: host,
      props: {
        chips: [{ emoji: '\u{1F44D}', from: [{ address: 'bob@example.com', name: 'Bob Sample' }] }],
        self: [],
        compact: true,
      },
    });
    mounted.push(() => void unmount(app));
    flushSync();
    expect(host.querySelector('ul')).toBeNull();
    // A role-less span's aria-label is not announced: the label must be real (hidden) text in the row.
    expect(host.querySelector('[data-mail-reaction-label]')!.textContent).toBe(
      m.mail_reaction_label({ names: 'Bob Sample', emoji: '\u{1F44D}' })
    );
    expect(
      host.querySelector('[data-mail-reactions-compact] [data-mail-reaction]')!.textContent
    ).toContain('\u{1F44D}');
  });
});
