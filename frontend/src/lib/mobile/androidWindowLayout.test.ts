import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Guardrail for the two window-layout behaviours that only exist in Kotlin.
 *
 * Both are invisible to every other check in this repository: they compile whatever they say, and
 * `tauri android init` or a Tauri upgrade regenerates `gen/android` from the template and drops
 * them. Neither can be caught by the frontend suite, which never runs inside an Activity.
 *
 * The keyboard half is the one worth stating twice. `android:windowSoftInputMode="adjustResize"`
 * is still in the manifest and is INERT: since Android 15 an edge-to-edge window is not resized
 * for the IME. Deleting the listener would therefore not break a build, would not fail a test that
 * only reads the manifest, and would silently put the composer back under the keyboard.
 */
const here = dirname(fileURLToPath(import.meta.url));
const ANDROID_MAIN = resolve(here, '../../../src-tauri/gen/android/app/src/main');

const mainActivity = readFileSync(
  resolve(ANDROID_MAIN, 'java/fr/emse/canari/MainActivity.kt'),
  'utf8'
);
const manifest = readFileSync(resolve(ANDROID_MAIN, 'AndroidManifest.xml'), 'utf8');

/**
 * The body of the brace block opened by the first `{` at or after `opener` in `source`, its braces
 * balanced - so an assertion about a listener reads THAT listener and never runs on into a later
 * block (a lazy match up to some `insets }` could end in any block below it). Null when `opener` is
 * absent or its block never closes. Kotlin string templates (`${...}`) balance too.
 */
function blockBody(source: string, opener: string): string | null {
  const at = source.indexOf(opener);
  if (at < 0) return null;
  const open = source.indexOf('{', at);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  return null;
}

/** The guard this replaced, kept to show what it let through (second review of #3556). */
const OLD_LAZY_GUARD =
  /setOnApplyWindowInsetsListener\(content\) \{ _, insets ->[\s\S]*?\n\s*insets\n\s*\}/;

/** Whether the insets listener of `source` hands back the `insets` it was given, untouched. */
function listenerReturnsItsInsets(source: string): boolean {
  const body = blockBody(source, 'setOnApplyWindowInsetsListener(content)');
  return body !== null && /\n\s*insets\s*$/.test(body) && !body.includes('Builder(insets)');
}

describe('Android window layout (anti-regression)', () => {
  it('lets the page set the bar icon appearance, because enableEdgeToEdge() only decides once', () => {
    // `uiMode` is in configChanges, so a live OS theme switch never recreates the activity and the
    // icons chosen at start stay: white on a white page. Only a run on a phone shows the pixels;
    // this pins the two ends of the bridge so neither can be dropped silently.
    expect(mainActivity).toContain('addJavascriptInterface(ThemeBridge(), "canariTheme")');
    expect(mainActivity).toContain('isAppearanceLightStatusBars = light');
    expect(mainActivity).toContain('isAppearanceLightNavigationBars = light');
    const store = readFileSync(resolve(here, '../stores/themeStore.svelte.ts'), 'utf8');
    expect(store).toContain('canariTheme?.set?.(theme)');
  });

  it('declares the gesture exclusions of both edges through the canariGestures bridge', () => {
    // Both ends pinned: a regenerated activity dropping the interface would silently bring back the
    // reply swipe that closes the conversation (Mi 9T, 2026-10-14), and no other gate sees it.
    expect(mainActivity).toContain('addJavascriptInterface(GestureBridge(), "canariGestures")');
    expect(mainActivity).toContain('ViewCompat.setSystemGestureExclusionRects');
    const page = readFileSync(resolve(here, './edgeGestureExclusion.ts'), 'utf8');
    expect(page).toContain('setRightBand');
    expect(page).toContain('clearRightBand');
    // The feed's left edge (camera swipe, Mi 9T 2026-10-21) rides the same interface.
    expect(mainActivity).toContain('fun setLeftBand(topPx: Int, bottomPx: Int)');
    expect(mainActivity).toContain('fun clearLeftBand()');
    expect(page).toContain('setLeftBand');
    expect(page).toContain('clearLeftBand');
  });

  it('asks for edge-to-edge rather than inheriting it', () => {
    // The web layer reads system-bar insets through the --safe-area-inset-* variables (published by MainActivity), and
    // app.html asks for them with viewport-fit=cover. Both are worthless if the window does not go
    // edge to edge. Android 15 enforces it for targetSdk >= 35, which is why losing this call
    // would look harmless on a recent phone - and put the composer back under the navigation bar
    // on every Android 9-14 device, and on the OEM builds that never applied it consistently.
    expect(mainActivity).toContain('enableEdgeToEdge(');
    expect(mainActivity).toContain('import androidx.activity.enableEdgeToEdge');
    // A 3-button bar gets a 90 % white scrim by default, which showed as a white strip under a grey
    // page. Both halves are needed: a transparent style, and the system's own contrast scrim off.
    expect(mainActivity).toContain('SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT)');
    expect(mainActivity).toContain('window.isNavigationBarContrastEnforced = false');
    const appHtml = readFileSync(resolve(here, '../../app.html'), 'utf8');
    expect(appHtml).toContain('viewport-fit=cover');
  });

  it('publishes the window insets to the page, because the WebView cannot be trusted to (Chrome 124 reported 0)', () => {
    // Measured 2026-12-12, Android 15 emulator, System WebView Chrome/124: env(safe-area-inset-top)
    // and -bottom were 0 on an edge-to-edge window and the header drew under the status bar. The
    // window knows the insets, so it tells the page: ONE source on Android. The bottom goes under
    // the -unpinned name (the keyboard store owns --safe-area-inset-bottom), and a new document gets
    // them again at its ready signal.
    expect(mainActivity).toContain(
      'WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()'
    );
    const listener = blockBody(mainActivity, 'setOnApplyWindowInsetsListener(content)') ?? '';
    expect(listener).toContain('publishSafeArea(');
    const ready = blockBody(mainActivity, 'fun pageReady()') ?? '';
    expect(ready).toContain('publishSafeArea(');
    expect(ready).toContain('forget = true');
    const script = readFileSync(
      resolve(ANDROID_MAIN, 'java/fr/emse/canari/keyboard/SafeAreaInsets.kt'),
      'utf8'
    );
    for (const name of [
      '--safe-area-inset-top',
      '--safe-area-inset-left',
      '--safe-area-inset-right',
      '--safe-area-inset-bottom-unpinned',
    ]) {
      expect(script).toContain(`'${name}'`);
    }
    expect(script).not.toContain("'--safe-area-inset-bottom'");
    // The variables the script writes are the ones app.css defines.
    const css = readFileSync(resolve(here, '../../app.css'), 'utf8');
    expect(css).toContain('--safe-area-inset-bottom-unpinned: env(safe-area-inset-bottom');
    expect(css).toContain('--safe-area-inset-top: env(safe-area-inset-top');
  });

  it('paints the window background the app answers with, not the theme default', () => {
    // The WebView is transparent so that windowBackground shows through while SvelteKit hydrates.
    // With no windowBackground of ours, that gap was the parent theme's grey colorBackground while
    // app_background sat defined in two configurations and referenced by nothing.
    const theme = readFileSync(resolve(ANDROID_MAIN, 'res/values/themes.xml'), 'utf8');
    // launch_background is app_background with the launch logo on top, so the gap still paints it.
    expect(theme).toContain(
      '<item name="android:windowBackground">@drawable/launch_background</item>'
    );
    const launch = readFileSync(
      resolve(ANDROID_MAIN, 'res/drawable/launch_background.xml'),
      'utf8'
    );
    expect(launch).toContain('<item android:drawable="@color/app_background"/>');
    for (const dir of ['values', 'values-night']) {
      const colors = readFileSync(resolve(ANDROID_MAIN, `res/${dir}/colors.xml`), 'utf8');
      expect(colors).toMatch(/<color name="app_background">#FF[0-9A-Fa-f]{6}<\/color>/);
    }
  });

  it('handles the IME inset itself, because adjustResize cannot', () => {
    // The manifest attribute is kept for pre-Android-15 devices, where it does work.
    expect(manifest).toContain('android:windowSoftInputMode="adjustResize"');
    expect(mainActivity).toContain('setOnApplyWindowInsetsListener');
    expect(mainActivity).toContain('WindowInsetsCompat.Type.ime()');
  });

  it('passes the insets on untouched - the PAGE drops the navigation-bar strip under an overlay keyboard', () => {
    // The navigation bar is behind the keyboard while it is up, so its env(safe-area-inset-bottom)
    // strip must not be reserved then. The shell used to withdraw it (`Insets.of(bars.left,
    // bars.top, bars.right, 0)`), but Chromium applies a new env() a frame or more after the
    // keyboard's announcement, so the composer's floor stepped 12 px a frame late and the thread's
    // bottom was written twice (#3556, D2, measured on the Mi 9T). The page now pins
    // --safe-area-inset-bottom to 0 in the announcement's own task (keyboardSafeAreaBottomOverride),
    // and the shell must not withdraw anything, or the two would fight again.
    expect(listenerReturnsItsInsets(mainActivity)).toBe(true);
    expect(mainActivity).not.toContain('WindowInsetsCompat.Builder(insets)');
    expect(mainActivity).not.toMatch(/Insets\.of\(bars\.left, bars\.top, bars\.right, 0\)/);
  });

  it("the listener guard reads the listener's own block, never a later one", () => {
    // A listener that withdraws the bar, followed by an unrelated block ending in `insets`: the lazy
    // match used to run on to that second block and pass.
    const withdrawn = [
      'ViewCompat.setOnApplyWindowInsetsListener(content) { _, insets ->',
      '    val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom',
      '    insets.withdrawn()',
      '}',
      'fun later(insets: WindowInsetsCompat): WindowInsetsCompat {',
      '    log("${insets}")',
      '    insets',
      '  }',
    ].join('\n');
    expect(OLD_LAZY_GUARD.test(withdrawn)).toBe(true);
    expect(listenerReturnsItsInsets(withdrawn)).toBe(false);
    const untouched = withdrawn.replace('    insets.withdrawn()', '    insets');
    expect(listenerReturnsItsInsets(untouched)).toBe(true);
  });

  it('starts a phone in portrait and lets a tablet rotate', () => {
    expect(mainActivity).toContain('R.bool.canari_lock_portrait');
    expect(mainActivity).toContain(
      'requestedOrientation = requestedOrientationFor(OrientationMode.PORTRAIT, lockPortrait())'
    );
    // No literal orientation in the manifest: one value there could not serve both form factors.
    expect(manifest).not.toContain('android:screenOrientation');

    const phone = readFileSync(resolve(ANDROID_MAIN, 'res/values/bools.xml'), 'utf8');
    const tablet = readFileSync(resolve(ANDROID_MAIN, 'res/values-sw600dp/bools.xml'), 'utf8');
    expect(phone).toMatch(/<bool name="canari_lock_portrait">true<\/bool>/);
    expect(tablet).toMatch(/<bool name="canari_lock_portrait">false<\/bool>/);
  });

  it('keeps every config change a rotation makes declared, so a turn never restarts the activity', () => {
    // Losing one of them would tear the WebView down on every rotation - the MLS state reloads, and
    // an in-flight send is interrupted, for a movement of the wrist. Since 2026-11-09 a PHONE turns
    // too, on the video and camera screens (screen-orientation.md), so this holds for every device.
    const activity = manifest.match(/<activity[\s\S]*?>/)?.[0] ?? '';
    const changes = activity.match(/android:configChanges="([^"]*)"/)?.[1].split('|') ?? [];
    for (const change of ['orientation', 'screenSize', 'smallestScreenSize', 'screenLayout']) {
      expect(changes).toContain(change);
    }
    // The proof on a phone is this line in logcat at a turn, and no second onCreate.
    expect(mainActivity).toContain('configuration changed in place');
  });

  it('lets the page ask for an orientation through the canariOrientation bridge', () => {
    // Both ends pinned: a regenerated activity dropping the interface would leave every video and
    // camera screen portrait, and no compile notices.
    expect(mainActivity).toContain(
      'addJavascriptInterface(OrientationBridge(), "canariOrientation")'
    );
    expect(mainActivity).toContain('OrientationMode.parse(mode)');
    const page = readFileSync(resolve(here, './screenOrientation.svelte.ts'), 'utf8');
    expect(page).toContain('canariOrientation');
  });

  it('logs the publish before the WebView exists once, not on every insets pass', () => {
    // The first publish is the page's ready signal; an unguarded line repeats per insets pass.
    const block =
      mainActivity.match(
        /if \(px == publishedSafeArea\) return[\s\S]*?no WebView yet[\s\S]*?return\s*\}/
      )?.[0] ?? '';
    expect(block).toContain('if (!loggedSafeAreaBeforeWebView)');
    expect(block).toContain('loggedSafeAreaBeforeWebView = true');
  });
});
