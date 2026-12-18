import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * THE AGENDA'S PHONE HEADER (alpha 3 reading, 2026-12-18): the month title wrapped to two lines and
 * the previous-month arrow sat over it at 360-390 px. The page is read as source, like the CSS
 * tests, because the layout rule is the classes.
 */
const source = readFileSync(join(__dirname, '+page.svelte'), 'utf8');

describe('the month title never wraps', () => {
  it('is one unbreakable line that does not shrink under its arrows', () => {
    const h2 = source.match(/<h2\s+class="[^"]*capitalize[^"]*"\s*>/)![0];
    expect(h2).toContain('whitespace-nowrap');
    expect(h2).toContain('shrink-0');
  });

  it('keeps the space filter off the title line on a phone', () => {
    const head = source.slice(source.indexOf('data-agenda-phone-head'));
    const row = head.slice(0, head.indexOf('</div>'));
    expect(row).toContain('{@render monthNav()}');
    expect(row).toContain('{@render moreButton()}');
    expect(row).not.toContain('spaceFilter');
    expect(source).toContain('data-agenda-phone-filter');
  });
});

describe('the moderation banner is opaque over the backdrop', () => {
  it('mixes its tint into the solid surface instead of a translucent amber', () => {
    expect(source).not.toMatch(/bg-amber-warn\/10 hover:bg-amber-warn\/15/);
    expect(source).toContain('var(--cn-surface-solid)');
  });
});
