import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * THE AGENDA'S PHONE HEADER. Alpha 3 (2026-12-18): the month title wrapped to two lines and the
 * previous arrow sat over it at 360-390 px. 2026-12-21: the phone is list-first, the title opens the
 * month sheet, and the moderation queue is a shield beside "...". The sources are read like the CSS
 * tests, because the layout rule is the classes.
 */
const page = readFileSync(join(__dirname, '+page.svelte'), 'utf8');
const phone = readFileSync(
  join(__dirname, '../../lib/components/calendar/AgendaPhone.svelte'),
  'utf8'
);

describe('the month title never wraps', () => {
  it('is one unbreakable line that does not shrink under its arrows', () => {
    const title = phone.slice(phone.indexOf('data-agenda-month-title') - 400);
    const classes = title.match(/class="([^"]*capitalize[^"]*)"/)![1];
    expect(classes).toContain('whitespace-nowrap');
    expect(classes).toContain('shrink-0');
  });

  it('keeps the space filter off the title line on a phone', () => {
    expect(phone).not.toContain('spaceFilter');
    expect(page).toContain('data-agenda-phone-filter');
  });

  it('hands the page its own buttons through one slot, so the page owns the menus', () => {
    expect(phone).toContain('{@render actions?.()}');
    const slot = page.slice(page.indexOf('{#snippet actions()}', page.indexOf('<AgendaPhone')));
    const body = slot.slice(0, slot.indexOf('{/snippet}'));
    expect(body).toContain('{@render moderateButton()}');
    expect(body).toContain('{@render moreButton()}');
  });
});

describe('the moderation queue is a shield with its count, not a banner', () => {
  it('has no full-width banner left on the page', () => {
    expect(page).not.toContain('calendar_moderate_open');
    expect(page).not.toMatch(/color-mix\(in_srgb,var\(--color-amber-warn\)/);
  });

  it('links to the same queue, names the count for a screen reader, and shows only to moderators', () => {
    const snippet = page.slice(page.indexOf('{#snippet moderateButton()}'));
    const body = snippet.slice(0, snippet.indexOf('{/snippet}'));
    expect(body).toContain('{#if canModerateAgenda}');
    expect(body).toContain("resolve('/admin/agenda')");
    expect(body).toContain('m.calendar_moderate_count({ count: pendingCount })');
    expect(body).toContain('{pendingCount}');
  });

  it('sits beside "..." on the desktop toolbar too', () => {
    const toolbar = page.slice(page.indexOf('{#snippet toolbarActions()}'));
    const body = toolbar.slice(0, toolbar.indexOf('{/snippet}'));
    expect(body).toContain('{@render moderateButton()}');
  });
});
