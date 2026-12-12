import { describe, expect, it } from 'vitest';
import { withoutAnyComments } from './lib/styles/markupSources';
import { sourceFiles } from './test/sourceTree';

/**
 * EVERY SAFE AREA, ALL FOUR SIDES, HAS ONE SOURCE PER PLATFORM (measured 2026-12-12: Android 15,
 * System WebView Chrome/124, `env(safe-area-inset-top)` was 0 and the header drew under the status
 * bar).
 *
 * `app.css` defines `--safe-area-inset-top/-left/-right` and `--safe-area-inset-bottom-unpinned`
 * from `env()` - the browser's answer. iOS and Android publish the real values inline on `<html>`
 * (`canari_ios.mm`, `MainActivity.kt`), which outranks the stylesheet. A component reading `env()`
 * itself would skip the native value, which is exactly the defect: it would read the WebView's 0.
 * `safeAreaBottomPin.test.ts` keeps the bottom's pin; this one keeps the rest. Comments are not
 * reads, so they are stripped first.
 */
const THE_DEFINITION = 'src/app.css';

describe('the safe area has one reader of env()', () => {
  it('no file but app.css reads env(safe-area-inset-*) directly', () => {
    const files = sourceFiles({
      under: 'src',
      extensions: ['ts', 'svelte', 'css', 'html'],
      tests: 'exclude',
    });
    const definition = files.find((f) => f.path === THE_DEFINITION);
    for (const side of ['top', 'left', 'right']) {
      expect(definition?.text).toContain(`--safe-area-inset-${side}: env(safe-area-inset-${side}`);
    }
    const offenders = files
      .filter((f) => f.path !== THE_DEFINITION)
      .filter((f) => /env\(\s*safe-area-inset-/.test(withoutAnyComments(f.text)))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('app.css itself reads env() only in the four definitions', () => {
    const files = sourceFiles({ under: 'src', extensions: ['css'], tests: 'exclude' });
    const css = withoutAnyComments(files.find((f) => f.path === THE_DEFINITION)?.text ?? '');
    const reads = css.match(/env\(\s*safe-area-inset-[a-z]+/g) ?? [];
    expect(reads.sort()).toEqual([
      'env(safe-area-inset-bottom',
      'env(safe-area-inset-left',
      'env(safe-area-inset-right',
      'env(safe-area-inset-top',
    ]);
  });
});
