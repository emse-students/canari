import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setPrivacyScreen } from './privacyScreen';

afterEach(() => vi.unstubAllGlobals());

const here = dirname(fileURLToPath(import.meta.url));
const native = (path: string) =>
  readFileSync(resolve(here, '../../../src-tauri/gen', path), 'utf8');

describe('the privacy screen', () => {
  it('reaches the Android bridge, then the iOS handler, with the hold as asked', () => {
    const set = vi.fn();
    vi.stubGlobal('canariPrivacyScreen', { set });
    setPrivacyScreen(true);
    setPrivacyScreen(false);
    expect(set.mock.calls).toEqual([[true], [false]]);
    vi.unstubAllGlobals();

    const postMessage = vi.fn();
    vi.stubGlobal('webkit', { messageHandlers: { canariPrivacyScreen: { postMessage } } });
    setPrivacyScreen(true);
    expect(postMessage.mock.calls).toEqual([[{ hold: true }]]);
  });

  it('is registered by both shells under the name the page uses', () => {
    const activity = native('android/app/src/main/java/fr/emse/canari/MainActivity.kt');
    // Android: one origin-checked message port (androidBridgesTransport.test.ts), not an interface.
    expect(activity).toContain('"set" -> PrivacyScreenBridge().set(c.bool(0) ?: return false)');
    expect(activity).not.toContain('addJavascriptInterface(PrivacyScreenBridge()');
    expect(activity).toContain('WindowManager.LayoutParams.FLAG_SECURE');
    const ios = native('apple/Sources/canari/canari_ios.mm');
    expect(ios).toContain('name:@"canariPrivacyScreen"');
    // The cover is laid BEFORE the snapshot iOS takes after willResignActive.
    expect(ios).toMatch(
      /CanariOnWillResignActive[^{]*\{\s*\/\/[^\n]*\n\s*CanariCoverForSwitcher\(\);/
    );
  });
});
