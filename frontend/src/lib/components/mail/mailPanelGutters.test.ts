/**
 * THE MAIL PANELS' GUTTERS ARE THE APP'S (owner, 2026-12-09): folders, list and reader are
 * `.sidebar-panel` / `.chat-thread-panel` cards, each carrying half a gutter on its inner side. Two
 * `.sidebar-panel` in a row (folders, list) must not leave half the gap of the others. The gate
 * reads the rule and the markup; no rendering test sees the layout.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/app.css', 'utf8');
const screen = readFileSync('src/lib/components/mail/MailScreen.svelte', 'utf8');

describe('the Mail panels gutters', () => {
  it('gives a second sidebar panel the half gutter the first one lacks on its left', () => {
    expect(css).toMatch(
      /\.sidebar-panel \+ \.sidebar-panel\s*\{\s*margin-left: var\(--panel-gutter-half\);/
    );
    // One token feeds every card's share of the gutter, so no pair can drift.
    expect(css).toMatch(/--panel-gutter-half: calc\(var\(--panel-gutter\) \/ 2\)/);
    expect(css).toMatch(
      /\.chat-thread-panel \{\s*margin: var\(--panel-gutter\) var\(--panel-gutter\) var\(--panel-gutter\) var\(--panel-gutter-half\)/
    );
  });

  it('draws folders, list and reader with the shared card classes only, no ad-hoc spacing', () => {
    const wide = screen.slice(screen.indexOf('data-mail-layout="wide"'));
    expect(wide.match(/class="sidebar-panel /g)).toHaveLength(2);
    expect(wide).toContain('class="chat-thread-panel ');
    // Margins between the cards come from the shared classes, never from a class on the Mail markup.
    expect(wide.slice(0, wide.indexOf('</div>'))).not.toMatch(/class="[^"]*[ ]m[xy]?-\d/);
  });
});

describe('the Mail create button', () => {
  it('is the "+" of the phone header (beside the magnifier), the big button atop the folder column on desktop', () => {
    expect(screen).not.toContain('data-mail-compose-fab');
    const header = screen.slice(screen.indexOf('<header class="flex items-center'));
    expect(header.slice(0, header.indexOf('</header>'))).toContain('data-mail-compose');
    const aside = screen.slice(screen.indexOf('<aside'), screen.indexOf('</aside>'));
    expect(aside).toContain('mail_compose_open');
  });
});

describe('the Mail thread grid', () => {
  const thread = readFileSync('src/lib/components/mail/MailThread.svelte', 'utf8');

  it('draws the folded and the open avatar from ONE class, at one size', () => {
    expect(thread).toMatch(/const AVATAR_CLASS = 'h-10 w-10 shrink-0 rounded-full text-sm'/);
    expect(thread.match(/class=\{AVATAR_CLASS\}/g)).toHaveLength(2);
    expect(thread).not.toMatch(/h-8 w-8 shrink-0 rounded-full/);
  });

  it('separates messages by dividers, and never puts one in a card and the next bare', () => {
    expect(thread).toContain('divide-y');
    const folded = thread.slice(
      thread.indexOf('data-mail-message-folded') - 200,
      thread.indexOf('data-mail-message-folded')
    );
    expect(folded).not.toMatch(/bg-cn-surface-alt|rounded-lg|px-3/);
    // The hidden-messages pill sits in its own padded row, so the dividers stay continuous.
    expect(thread).toMatch(/<div class="py-3" data-mail-thread-gap-row>\s*<Button/);
    // Bodies and the quote pill start at the inset: no indent class on the article tag.
    const article = /<article\s[^>]*data-mail-message[\s>][^>]*>/.exec(thread)?.[0] ?? '';
    expect(article).toContain('py-3');
    expect(article).not.toMatch(/\b(pl|px|ml)-\d/);
  });
});
