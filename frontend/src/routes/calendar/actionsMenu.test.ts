import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EXPORT_KEY,
  SUBSCRIBE_KEY,
  parseActionKey,
  sheetKey,
} from '$lib/calendar/calendarMenuSections';

/**
 * THE CALENDAR'S ACTIONS (owner, 2026-12-22): Subscribe and Download are toolbar buttons when
 * there is room and fold behind "..." only on a phone. The split is the page's source (like the
 * phone header test, the layout rule IS the markup), the key parsing is a pure function.
 */
const page = readFileSync(join(__dirname, '+page.svelte'), 'utf8');
const toolbar = page.slice(page.indexOf('{#snippet toolbarActions()}'));
const toolbarBody = toolbar.slice(0, toolbar.indexOf('{/snippet}'));

describe('the breakpoint split', () => {
  it('draws Subscribe and Download in the toolbar on anything but a phone', () => {
    expect(toolbarBody).toContain("{#if shape !== 'phone'}");
    expect(toolbarBody).toContain('data-calendar-subscribe');
    expect(toolbarBody).toContain('data-calendar-download');
  });

  it('never draws the "..." in the toolbar, only through the phone header slot', () => {
    expect(toolbarBody).not.toContain('moreButton');
    const phone = page.slice(page.indexOf("{#if shape === 'phone'}\n      <!-- THE PHONE"));
    expect(phone).toContain('{@render moreButton()}');
  });

  it('closes both menus when the shape crosses phone and wide', () => {
    expect(page).toContain("(before === 'phone') !== (shape === 'phone')");
    expect(page).toMatch(/moreMenu\.close\(\);\s*downloadMenu\.close\(\);/);
  });
});

describe('parseActionKey', () => {
  const sheet = { id: 'pub:1' } as never;
  it('reads the fixed keys', () => {
    expect(parseActionKey(SUBSCRIBE_KEY)).toEqual({ kind: 'subscribe' });
    expect(parseActionKey(EXPORT_KEY)).toEqual({ kind: 'export' });
  });
  it('reads a sheet key, whatever the id holds', () => {
    expect(parseActionKey(sheetKey('png', sheet))).toEqual({
      kind: 'download',
      format: 'png',
      sheetId: 'pub:1',
    });
  });
  it('refuses what it does not know', () => {
    for (const key of ['', 'gif:1', 'pdf:', ':1', 'pdf', 'other']) {
      expect(parseActionKey(key)).toEqual({ kind: 'unknown' });
    }
  });
});

describe('the phone sheet', () => {
  it('insets the association filter onto the MenuList rows', () => {
    const wrapper = page.slice(page.indexOf('data-calendar-sheet-associations') - 200);
    expect(wrapper).toContain('px-1');
    expect(wrapper).toContain('[data-agenda-association-list]>div:first-child]:px-2');
  });
});
