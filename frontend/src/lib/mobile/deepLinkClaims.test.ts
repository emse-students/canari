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
  it('claims a URL once and refuses every repeat', async () => {
    const claims = createDeepLinkClaims(fakeStorage());
    await expect(claims.claim(URL_A)).resolves.toBe(true);
    await expect(claims.claim(URL_A)).resolves.toBe(false);
    await expect(claims.claim(URL_A)).resolves.toBe(false);
  });

  it('lets a DIFFERENT URL through - a second notification is not a replay', async () => {
    const claims = createDeepLinkClaims(fakeStorage());
    await expect(claims.claim(URL_A)).resolves.toBe(true);
    await expect(claims.claim(URL_B)).resolves.toBe(true);
    await expect(claims.claim(URL_B)).resolves.toBe(false);
  });

  // THE REGRESSION. A WebView reload wipes every module variable but keeps `sessionStorage`, while
  // the Rust plugin keeps answering `getCurrent()` with the original launch URL. An in-memory guard
  // therefore let the reload re-publish `notifNav` and teleport the user into the conversation that
  // had launched the app - measured on hardware 15 minutes after the launch, 2026-08-07.
  it('survives a reload: a new instance over the same storage does not re-claim', async () => {
    const storage = fakeStorage();
    await expect(createDeepLinkClaims(storage).claim(URL_A)).resolves.toBe(true);
    // A reload = fresh module state, same session storage.
    await expect(createDeepLinkClaims(storage).claim(URL_A)).resolves.toBe(false);
  });

  it('does NOT survive a new session: a cold start still processes its launch URL', async () => {
    await expect(createDeepLinkClaims(fakeStorage()).claim(URL_A)).resolves.toBe(true);
    // A new process = a new WebView = empty storage.
    await expect(createDeepLinkClaims(fakeStorage()).claim(URL_A)).resolves.toBe(true);
  });

  it('still guards in memory when storage is unavailable', async () => {
    const claims = createDeepLinkClaims(null);
    await expect(claims.claim(URL_A)).resolves.toBe(true);
    await expect(claims.claim(URL_A)).resolves.toBe(false);
  });

  it('never throws when storage denies access, and keeps guarding', async () => {
    const storage = fakeStorage();
    storage.denied = true;
    const claims = createDeepLinkClaims(storage);
    await expect(claims.claim(URL_A)).resolves.toBe(true);
    await expect(claims.claim(URL_A)).resolves.toBe(false);
  });

  it('re-arms after a reset', async () => {
    const storage = fakeStorage();
    const claims = createDeepLinkClaims(storage);
    await expect(claims.claim(URL_A)).resolves.toBe(true);
    claims.reset();
    await expect(claims.claim(URL_A)).resolves.toBe(true);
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
        // A Promise, as the message-port bridge answers (the shell settles it from the UI thread).
        claim: async (url: string) => {
          if (url === last) return false;
          last = url;
          return true;
        },
      };
    }
    const CALLBACK = 'fr.emse.canari://callback?code=spent&state=s';

    it('refuses a launch URL a previous WebView of this process already acted on', async () => {
      const bridge = nativeClaim();
      // Morning: the first WebView takes the sign-in callback.
      await expect(createDeepLinkClaims(fakeStorage(), () => bridge).claim(CALLBACK)).resolves.toBe(
        true
      );
      // A text-size change: a NEW WebView, an EMPTY sessionStorage, the same plugin answer.
      const recreated = createDeepLinkClaims(fakeStorage(), () => bridge);
      await expect(recreated.claim(CALLBACK)).resolves.toBe(false);
    });

    it('still lets a different link through, and refuses it again in the next WebView', async () => {
      const bridge = nativeClaim();
      await createDeepLinkClaims(fakeStorage(), () => bridge).claim(CALLBACK);
      const second = createDeepLinkClaims(fakeStorage(), () => bridge);
      await expect(second.claim(URL_A)).resolves.toBe(true);
      await expect(createDeepLinkClaims(fakeStorage(), () => bridge).claim(URL_A)).resolves.toBe(
        false
      );
    });

    it('A, then B, then A in a new WebView: A is a new event, as in LaunchUrlClaim (last URL only)', async () => {
      const bridge = nativeClaim();
      const first = createDeepLinkClaims(fakeStorage(), () => bridge);
      await expect(first.claim(URL_A)).resolves.toBe(true);
      await expect(first.claim(CALLBACK)).resolves.toBe(true);
      // The plugin now answers CALLBACK, never A again; were A handed in, it is a new link.
      await expect(createDeepLinkClaims(fakeStorage(), () => bridge).claim(URL_A)).resolves.toBe(
        true
      );
    });

    it('accuses a missing bridge on Android, once, and says nothing elsewhere', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const android = createDeepLinkClaims(
        fakeStorage(),
        () => null,
        () => true
      );
      await expect(android.claim(URL_A)).resolves.toBe(true);
      await expect(android.claim(CALLBACK)).resolves.toBe(true);
      expect(error).toHaveBeenCalledTimes(1);
      error.mockClear();
      const elsewhere = createDeepLinkClaims(
        fakeStorage(),
        () => null,
        () => false
      );
      await expect(elsewhere.claim(URL_A)).resolves.toBe(true);
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    });

    it('uses the very name the contract and MainActivity give the bridge, as an ask', () => {
      const contract = JSON.parse(
        readFileSync(
          resolve(__dirname, '../../../../libs/contracts/android-page-bridges.json'),
          'utf8'
        )
      ) as { bridges: Record<string, Record<string, { args: string[]; ask?: boolean }>> };
      expect(contract.bridges[NATIVE_BRIDGE_NAME].claim).toEqual({ args: ['string'], ask: true });
      const kotlin = readFileSync(
        resolve(
          __dirname,
          '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/MainActivity.kt'
        ),
        'utf8'
      );
      expect(kotlin).toContain(`"${NATIVE_BRIDGE_NAME}" -> when (c.method) {`);
      expect(kotlin).toContain('"claim" -> answerDeepLinkClaim(');
      expect(kotlin).not.toContain(
        `addJavascriptInterface(DeepLinkBridge(), "${NATIVE_BRIDGE_NAME}")`
      );
    });

    it('consumes the link process-wide only AFTER the answer is in hand (acknowledge)', async () => {
      const calls: string[] = [];
      let settle: (v: boolean) => void = () => {};
      const bridge = {
        claim: () => {
          calls.push('claim');
          return new Promise<boolean>((r) => (settle = r));
        },
        acknowledge: () => void calls.push('acknowledge'),
      };
      const claims = createDeepLinkClaims(fakeStorage(), () => bridge);
      const first = claims.claim(CALLBACK);
      expect(calls).toEqual(['claim']);
      settle(true);
      await expect(first).resolves.toBe(true);
      expect(calls).toEqual(['claim', 'acknowledge']);
    });

    it('a page hidden before the answer does NOT act, acknowledges nothing, and leaves the link to the next document', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const acknowledged: string[] = [];
      const storage = fakeStorage();
      const hidden = Object.assign(new Error('x'), { pageHidden: true });
      const dying = createDeepLinkClaims(storage, () => ({
        claim: () => Promise.reject(hidden),
        acknowledge: (u: string) => void acknowledged.push(u),
      }));
      await expect(dying.claim(CALLBACK)).resolves.toBe(false);
      expect(acknowledged).toEqual([]);
      // Not an accusation: the page going away is expected.
      expect(error).not.toHaveBeenCalled();
      // The local claim was released too (storage and memory), so the next document of the session acts.
      expect(storage.raw.has('canari:deeplink:handled')).toBe(false);
      const next = createDeepLinkClaims(storage, () => ({
        claim: async () => true,
        acknowledge: (u: string) => void acknowledged.push(u),
      }));
      await expect(next.claim(CALLBACK)).resolves.toBe(true);
      expect(acknowledged).toEqual([CALLBACK]);
      error.mockRestore();
    });

    it('a plain rejection (no port) is still an accusation with the local claim standing', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const claims = createDeepLinkClaims(fakeStorage(), () => ({
        claim: () => Promise.reject(new Error('the bridge port is absent')),
      }));
      await expect(claims.claim(CALLBACK)).resolves.toBe(true);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });

    it('a refusal acknowledges nothing', async () => {
      const acknowledge = vi.fn();
      const claims = createDeepLinkClaims(fakeStorage(), () => ({
        claim: async () => false,
        acknowledge,
      }));
      await expect(claims.claim(CALLBACK)).resolves.toBe(false);
      expect(acknowledge).not.toHaveBeenCalled();
    });

    it('waits for the shell answer, and records the local claim BEFORE it comes', async () => {
      let settle: (v: boolean) => void = () => {};
      const bridge = { claim: () => new Promise<boolean>((r) => (settle = r)) };
      const claims = createDeepLinkClaims(fakeStorage(), () => bridge);
      const first = claims.claim(CALLBACK);
      // A repeat in this WebView is refused at once, without asking the shell again.
      await expect(claims.claim(CALLBACK)).resolves.toBe(false);
      settle(false);
      await expect(first).resolves.toBe(false);
    });

    it('accuses a bridge whose request is rejected (no port) and falls back to the local claim', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const claims = createDeepLinkClaims(fakeStorage(), () => ({
        claim: () => Promise.reject(new Error('the bridge port is absent')),
      }));
      await expect(claims.claim(URL_A)).resolves.toBe(true);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });

    it('accuses a bridge that throws and falls back to the WebView-local claim', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const claims = createDeepLinkClaims(fakeStorage(), () => ({
        claim: () => {
          throw new Error('bridge gone');
        },
      }));
      await expect(claims.claim(URL_A)).resolves.toBe(true);
      await expect(claims.claim(URL_A)).resolves.toBe(false);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });

    it('asks no bridge where there is none (iOS, desktop, web)', async () => {
      const claims = createDeepLinkClaims(fakeStorage(), () => null);
      await expect(claims.claim(URL_A)).resolves.toBe(true);
      await expect(claims.claim(URL_A)).resolves.toBe(false);
    });
  });
});
