import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * THE CUSTOM TABS PLUGIN'S `<queries>` MUST NOT VANISH SILENTLY. On Android 11+ the provider search
 * (`CustomTabsPlugin.customTabsIntent`) sees only the packages declared visible: without the
 * Custom Tabs service action and the https VIEW intent it finds no browser, and every tab falls
 * back to the external one (the Jelly defect, 1.10.2-alpha.1). The manifest is the plugin's own and
 * merges into the app's; `androidCaptureManifest.test.ts` pins the app side the same way.
 */
const here = dirname(fileURLToPath(import.meta.url));
const MANIFEST = resolve(
  here,
  '../../../src-tauri/plugins/tauri-plugin-customtabs/android/src/main/AndroidManifest.xml'
);

/** The XML with every comment cut out (split on the markers, no regex replace). */
function withoutComments(xml: string): string {
  return xml
    .split('<!--')
    .map((chunk, i) => (i === 0 ? chunk : chunk.slice(chunk.indexOf('-->') + 3)))
    .join('');
}

const manifest = withoutComments(readFileSync(MANIFEST, 'utf8'));
const intents = manifest
  .split('<intent>')
  .slice(1)
  .map((c) => c.split('</intent>')[0]);

describe('customtabs plugin manifest <queries>', () => {
  it('declares a queries block', () => {
    expect(manifest).toMatch(/<queries>[\s\S]*<\/queries>/);
  });

  it('makes Custom Tabs service providers visible', () => {
    expect(
      intents.some((i) => i.includes('android.support.customtabs.action.CustomTabsService'))
    ).toBe(true);
  });

  it('makes https browsers visible (VIEW + BROWSABLE + https)', () => {
    expect(
      intents.some(
        (i) =>
          i.includes('android.intent.action.VIEW') &&
          i.includes('android.intent.category.BROWSABLE') &&
          /android:scheme="https"/.test(i)
      )
    ).toBe(true);
  });
});
