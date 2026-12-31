import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SYSTEM_THEME_EVENT, SYSTEM_THEME_GLOBAL } from '$lib/stores/themeStore.svelte';

/**
 * The iOS system-theme producer (docs/wiki/frontend/android-ios-parity.md). Nothing compiles
 * `canari_ios.mm` on a workstation, so its shape is pinned here: it reads the SCREEN's style (a
 * window override never touches it), dispatches the event the page listens to, and runs on the
 * change, at activation and after a page load.
 */
const here = dirname(fileURLToPath(import.meta.url));
const iosMm = readFileSync(
  resolve(here, '../../../src-tauri/gen/apple/Sources/canari/canari_ios.mm'),
  'utf8'
);

describe('iOS system theme producer (anti-regression)', () => {
  it('reads the screen trait and speaks the names the page listens for', () => {
    expect(iosMm).toContain('[UIScreen mainScreen].traitCollection.userInterfaceStyle');
    expect(iosMm).toContain(`window.${SYSTEM_THEME_GLOBAL}=`);
    expect(iosMm).toContain(`new CustomEvent('${SYSTEM_THEME_EVENT}',{detail:{dark:`);
  });

  it('observes the scene trait on iOS 17+, once', () => {
    expect(iosMm).toMatch(/@available\(iOS 17\.0, \*\)/);
    expect(
      iosMm.match(/registerForTraitChanges:@\[ \[UITraitUserInterfaceStyle class\] \]/g)
    ).toHaveLength(1);
  });

  it('publishes at activation and after a page load, not only on the change', () => {
    const publishes = iosMm.match(/CanariPublishSystemTheme\(\);/g) ?? [];
    // trait handler + activation + two page-load sites
    expect(publishes.length).toBeGreaterThanOrEqual(4);
  });
});
