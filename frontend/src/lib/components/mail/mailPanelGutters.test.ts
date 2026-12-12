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
  it('is the "+" of the search row on phones, the big button atop the folder column on desktop', () => {
    expect(screen).not.toContain('data-mail-compose-fab');
    expect(screen).toContain("onCompose={wide ? undefined : () => openCompose('new')}");
    const aside = screen.slice(screen.indexOf('<aside'), screen.indexOf('</aside>'));
    expect(aside).toContain('mail_compose_open');
  });
});
