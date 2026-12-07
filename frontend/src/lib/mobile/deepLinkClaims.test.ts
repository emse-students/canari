import { describe, expect, it, vi } from 'vitest';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { NATIVE_BRIDGE_NAME, createDeepLinkClaims } from './deepLinkClaims';

/** A `Storage` good enough for these tests, with a switch to make every access throw. */
function fakeStorage(): Storage & { denied: boolean; raw: Map<string, string> } {
  const raw = new Map<string, string>();
  const guard = <T>(fn: () => T): T => {
    if (store.denied) throw new DOMException('denied', 'SecurityError');
    return fn();
  };
  const store = {
    denied: false,
    raw,
    getItem: (k: string) => guard(() => raw.get(k) ?? null),
    setItem: (k: string, v: string) => guard(() => void raw.set(k, v)),
    removeItem: (k: string) => guard(() => void raw.delete(k)),
    clear: () => guard(() => raw.clear()),
    key: (i: number) => [...raw.keys()][i] ?? null,
    get length() {
      return raw.size;
    },
  } as Storage & { denied: boolean; raw: Map<string, string> };
  return store;
}

const URL_A = 'fr.emse.canari://chat/642f389a-2800-412d-ab7c-cc521587f97f';
const URL_B = 'fr.emse.canari://chat/00000000-0000-0000-0000-000000000000';

describe('deepLinkClaims', () => {
  it('claims a URL once and refuses every repeat', () => {
    const claims = createDeepLinkClaims(fakeStorage());
    expect(claims.claim(URL_A)).toBe(true);
    expect(claims.claim(URL_A)).toBe(false);
    expect(claims.claim(URL_A)).toBe(false);
  });

  it('lets a DIFFERENT URL through - a second notification is not a replay', () => {
    const claims = createDeepLinkClaims(fakeStorage());
    expect(claims.claim(URL_A)).toBe(true);
    expect(claims.claim(URL_B)).toBe(true);
    expect(claims.claim(URL_B)).toBe(false);
  });

  // THE REGRESSION. A WebView reload wipes every module variable but keeps `sessionStorage`, while
  // the Rust plugin keeps answering `getCurrent()` with the original launch URL. An in-memory guard
  // therefore let the reload re-publish `notifNav` and teleport the user into the conversation that
  // had launched the app - measured on hardware 15 minutes after the launch, 2026-08-07.
  it('survives a reload: a new instance over the same storage does not re-claim', () => {
    const storage = fakeStorage();
    expect(createDeepLinkClaims(storage).claim(URL_A)).toBe(true);
    // A reload = fresh module state, same session storage.
    expect(createDeepLinkClaims(storage).claim(URL_A)).toBe(false);
  });

  it('does NOT survive a new session: a cold start still processes its launch URL', () => {
    expect(createDeepLinkClaims(fakeStorage()).claim(URL_A)).toBe(true);
    // A new process = a new WebView = empty storage.
    expect(createDeepLinkClaims(fakeStorage()).claim(URL_A)).toBe(true);
  });

  it('still guards in memory when storage is unavailable', () => {
    const claims = createDeepLinkClaims(null);
    expect(claims.claim(URL_A)).toBe(true);
    expect(claims.claim(URL_A)).toBe(false);
  });

  it('never throws when storage denies access, and keeps guarding', () => {
    const storage = fakeStorage();
    storage.denied = true;
    const claims = createDeepLinkClaims(storage);
    expect(() => claims.claim(URL_A)).not.toThrow();
    expect(claims.claim(URL_A)).toBe(false);
  });

  it('re-arms after a reset', () => {
    const storage = fakeStorage();
    const claims = createDeepLinkClaims(storage);
    expect(claims.claim(URL_A)).toBe(true);
    claims.reset();
    expect(claims.claim(URL_A)).toBe(true);
    expect(storage.raw.get('canari:deeplink:handled')).toBe(URL_A);
  });

  describe('the process-scoped claim of an Android activity that was recreated', () => {
    /**
     * A native claim that outlives every fake WebView below, as the process does, and models
     * `LaunchUrlClaim`: it remembers the LAST url only (the plugin's `currentUrl` is one value too).
     */
    function nativeClaim() {
      let last: string | null = null;
      return {
        claim: (url: string) => {
          if (url === last) return false;
          last = url;
          return true;
        },
      };
    }
    const CALLBACK = 'fr.emse.canari://callback?code=spent&state=s';

    it('refuses a launch URL a previous WebView of this process already acted on', () => {
      const bridge = nativeClaim();
      // Morning: the first WebView takes the sign-in callback.
      expect(createDeepLinkClaims(fakeStorage(), () => bridge).claim(CALLBACK)).toBe(true);
      // A text-size change: a NEW WebView, an EMPTY sessionStorage, the same plugin answer.
      const recreated = createDeepLinkClaims(fakeStorage(), () => bridge);
      expect(recreated.claim(CALLBACK)).toBe(false);
    });

    it('still lets a different link through, and refuses it again in the next WebView', () => {
      const bridge = nativeClaim();
      createDeepLinkClaims(fakeStorage(), () => bridge).claim(CALLBACK);
      const second = createDeepLinkClaims(fakeStorage(), () => bridge);
      expect(second.claim(URL_A)).toBe(true);
      expect(createDeepLinkClaims(fakeStorage(), () => bridge).claim(URL_A)).toBe(false);
    });

    it('A, then B, then A in a new WebView: A is a new event, as in LaunchUrlClaim (last URL only)', () => {
      const bridge = nativeClaim();
      const first = createDeepLinkClaims(fakeStorage(), () => bridge);
      expect(first.claim(URL_A)).toBe(true);
      expect(first.claim(CALLBACK)).toBe(true);
      // The plugin now answers CALLBACK, never A again; were A handed in, it is a new link.
      expect(createDeepLinkClaims(fakeStorage(), () => bridge).claim(URL_A)).toBe(true);
    });

    it('accuses a missing bridge on Android, once, and says nothing elsewhere', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const android = createDeepLinkClaims(
        fakeStorage(),
        () => null,
        () => true
      );
      expect(android.claim(URL_A)).toBe(true);
      expect(android.claim(CALLBACK)).toBe(true);
      expect(error).toHaveBeenCalledTimes(1);
      error.mockClear();
      const elsewhere = createDeepLinkClaims(
        fakeStorage(),
        () => null,
        () => false
      );
      expect(elsewhere.claim(URL_A)).toBe(true);
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    });

    it('uses the very name MainActivity registers the bridge under', () => {
      const kotlin = readFileSync(
        resolve(
          __dirname,
          '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/MainActivity.kt'
        ),
        'utf8'
      );
      expect(kotlin).toContain(`addJavascriptInterface(DeepLinkBridge(), "${NATIVE_BRIDGE_NAME}")`);
    });

    it('accuses a bridge that throws and falls back to the WebView-local claim', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const claims = createDeepLinkClaims(fakeStorage(), () => ({
        claim: () => {
          throw new Error('bridge gone');
        },
      }));
      expect(claims.claim(URL_A)).toBe(true);
      expect(claims.claim(URL_A)).toBe(false);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });

    it('asks no bridge where there is none (iOS, desktop, web)', () => {
      const claims = createDeepLinkClaims(fakeStorage(), () => null);
      expect(claims.claim(URL_A)).toBe(true);
      expect(claims.claim(URL_A)).toBe(false);
    });
  });
});
