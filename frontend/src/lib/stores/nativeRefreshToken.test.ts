// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Which runtimes carry their own refresh credential.
 *
 * TWO FACTS DECIDE IT, AND THEY ARE DIFFERENT FACTS. The document's SCHEME says whether the ENGINE
 * can keep a third-party cookie at all - `tauri:` is WKWebView, which refuses the class outright.
 * The API's scheme says whether the SERVER can issue one this context would accept: `SameSite=None`
 * needs `Secure`, `Secure` needs TLS, and a `Lax` cookie cannot be SET third-party. Neither is the
 * user agent, where the platform would be a consequence standing in for the cause.
 *
 * Both are exactly what the server decides from - the request `Origin` and `ALLOW_INSECURE_COOKIES`
 * - so the two sides compute one answer from one pair of facts. The twin is
 * `usesBodyRefreshTransport(origin, thirdPartyCookieIsIssuable)` in
 * `apps/core-service/src/auth/refresh-transport.ts`.
 */

const isTauriRuntime = vi.fn(() => true);
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => isTauriRuntime() }));

const coreUrl = vi.fn(() => 'https://canari.emse.fr');
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => coreUrl() }));

const deviceOs = vi.fn(() => 'ios');
vi.mock('$lib/mls-client/mlsPlatform', () => ({ detectRuntimeDeviceOs: () => deviceOs() }));

/**
 * An in-memory stand-in for the credential FILE (`storeData`) and for the two ways of reading it: the
 * native probe (`native_credential_probe`, which reads the file itself and says unreadable), and the
 * plugin store, which on a failed load holds an EMPTY map without saying so (`storeLoadsEmpty`).
 */
const storeData = new Map<string, unknown>();
let storeBroken = false;
let fileUnreadable = false;
let storeLoadsEmpty = false;
let saves = 0;
let loads = 0;
let fileCorrupt = false;
/** Heals a store whose load failed when `reload` is asked (the file became readable). */
let reloadHeals = false;
/** Holds `save()` open, the way a truncate-then-write is for an instant; the file is TORN meanwhile. */
let saveGate: Promise<void> | null = null;
let tornWhileSaving = false;
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    if (command !== 'native_credential_probe') throw new Error(`unexpected command ${command}`);
    if (fileUnreadable) return { state: 'unreadable', kind: 'PermissionDenied', errno: 1 };
    if (fileCorrupt || tornWhileSaving) return { state: 'corrupt' };
    const token = storeData.get('refresh_token');
    if (typeof token === 'string') return { state: 'present', token };
    return {
      state: 'absent',
      lastEvent: (storeData.get('refresh_token_last_event') as string) ?? null,
    };
  },
}));
vi.mock('@tauri-apps/plugin-store', () => ({
  load: async () => {
    if (storeBroken) throw new Error('store unavailable');
    loads++;
    return {
      get: async (k: string) => (storeLoadsEmpty ? undefined : storeData.get(k)),
      set: async (k: string, v: unknown) => void storeData.set(k, v),
      delete: async (k: string) => void storeData.delete(k),
      reload: async () => {
        if (reloadHeals) storeLoadsEmpty = false;
      },
      save: async () => {
        saves++;
        if (saveGate) {
          tornWhileSaving = true;
          await saveGate;
          tornWhileSaving = false;
        }
      },
    };
  },
}));

const {
  NativeCredentialUnreadableError,
  parkNativeRefreshTokenForRevocation,
  readPendingRevocations,
  settlePendingRevocation,
  onlyCarriedCredentialCanExist,
  readNativeRefreshToken,
  usesBodyRefreshTransport,
  whyNoNativeRefreshToken,
  writeNativeRefreshToken,
} = await import('$lib/stores/nativeRefreshToken');

/** Puts the document on a scheme, the way each platform's WebView serves the app. */
function servedOver(protocol: string) {
  Object.defineProperty(window, 'location', {
    value: { ...window.location, protocol, href: `${protocol}//tauri.localhost/` },
    writable: true,
    configurable: true,
  });
}

/** The estate this build talks to. HTTPS is production and dev; HTTP is the local stack. */
function apiAt(origin: string) {
  coreUrl.mockReturnValue(origin);
}

afterEach(() => {
  isTauriRuntime.mockReturnValue(true);
  apiAt('https://canari.emse.fr');
  deviceOs.mockReturnValue('ios');
});

describe('usesBodyRefreshTransport', () => {
  it('is true on the custom scheme - iOS, macOS and a Linux desktop build - whatever the estate', () => {
    // WKWebView blocks the third-party class through ITP and publishes no opt-in, so no server-side
    // cookie attribute can rescue it. This answer must not become conditional on the deployment.
    servedOver('tauri:');
    apiAt('https://canari.emse.fr');
    expect(usesBodyRefreshTransport()).toBe(true);
    apiAt('http://localhost:8081');
    expect(usesBodyRefreshTransport()).toBe(true);
  });

  it('is FALSE on http(s) against an HTTPS API - Android and Windows, whose cookie is proven', () => {
    // WP-ANDROID-SESS-1 verified that durability on hardware, and A1 re-confirmed it across an
    // `am force-stop` on 2026-08-27. Production and dev are HTTPS, so this is the branch they take
    // and nothing proven on hardware is re-decided.
    apiAt('https://canari.emse.fr');
    servedOver('http:');
    expect(usesBodyRefreshTransport()).toBe(false);
    servedOver('https:');
    expect(usesBodyRefreshTransport()).toBe(false);
  });

  it('is TRUE on http(s) against a PLAIN-HTTP API, because no cookie can be set third-party there', () => {
    // The half that was missing until 2026-09-04. Over plain HTTP the only cookie available is
    // `SameSite=Lax`, and a `Lax` cookie cannot be SET in a third-party context - the shell discards
    // it on arrival. Measured on the local estate: the phone held 0 matching cookies against a
    // browser's 3, the server logged `cookies=[]`, and the device logged itself out before it had
    // published a key package, blocking every phone row of the campaign.
    apiAt('http://localhost:8081');
    servedOver('http:');
    expect(usesBodyRefreshTransport()).toBe(true);
    servedOver('https:');
    expect(usesBodyRefreshTransport()).toBe(true);
  });

  it('is false on the web whatever the scheme, because there is no native store to write to', () => {
    isTauriRuntime.mockReturnValue(false);
    servedOver('tauri:');
    expect(usesBodyRefreshTransport()).toBe(false);
    apiAt('http://localhost:8081');
    servedOver('http:');
    expect(usesBodyRefreshTransport()).toBe(false);
  });
});

describe('onlyCarriedCredentialCanExist - where an empty store proves there is no session', () => {
  it('is true on iOS, whatever the estate: WKWebView keeps no third-party cookie there', () => {
    servedOver('tauri:');
    deviceOs.mockReturnValue('ios');
    expect(onlyCarriedCredentialCanExist()).toBe(true);
    apiAt('http://localhost:8081');
    expect(onlyCarriedCredentialCanExist()).toBe(true);
  });

  it('is FALSE on macOS and Linux: the same scheme, but their cookie was never measured', () => {
    servedOver('tauri:');
    deviceOs.mockReturnValue('macos');
    expect(onlyCarriedCredentialCanExist()).toBe(false);
    deviceOs.mockReturnValue('linux');
    expect(onlyCarriedCredentialCanExist()).toBe(false);
  });

  it('is FALSE on Android and Windows against an HTTPS API, where the cookie is the credential', () => {
    servedOver('http:');
    deviceOs.mockReturnValue('android');
    expect(onlyCarriedCredentialCanExist()).toBe(false);
  });

  it('is true on Android and Windows against a PLAIN-HTTP API, where no cookie can be set', () => {
    servedOver('http:');
    deviceOs.mockReturnValue('android');
    apiAt('http://localhost:8081');
    expect(onlyCarriedCredentialCanExist()).toBe(true);
  });

  it('is false on the web', () => {
    isTauriRuntime.mockReturnValue(false);
    servedOver('tauri:');
    expect(onlyCarriedCredentialCanExist()).toBe(false);
  });
});

describe('whyNoNativeRefreshToken - the cause of an empty credential store', () => {
  afterEach(() => {
    storeData.clear();
    storeBroken = false;
    fileUnreadable = false;
    storeLoadsEmpty = false;
    saves = 0;
  });

  it('says never-written on an install that has no record', async () => {
    expect(await whyNoNativeRefreshToken()).toBe('never-written');
  });

  it('says signed-out after this device erased it', async () => {
    await writeNativeRefreshToken('t');
    await parkNativeRefreshTokenForRevocation();
    expect(await whyNoNativeRefreshToken()).toBe('signed-out');
  });

  it('says lost when it was written and the credential is gone anyway', async () => {
    await writeNativeRefreshToken('t');
    storeData.delete('refresh_token'); // the OS or a failed write took it, no sign-out did
    expect(await whyNoNativeRefreshToken()).toBe('lost');
  });

  it('says unreadable, never signed-out or never-written, when the file cannot be read', async () => {
    await writeNativeRefreshToken('t');
    fileUnreadable = true;
    expect(await whyNoNativeRefreshToken()).toBe('unreadable');
  });
});

// THE EMPTY STORE IS FALSE EVIDENCE (iOS, a push after a reboot and before the first unlock): the file
// cannot be read, the plugin swallows that into an empty map cached for the process, and an empty
// map reads exactly like a sign-out. Absent and unreadable are told apart AT THE SOURCE.
describe('an unreadable credential file is not an empty one', () => {
  afterEach(() => {
    storeData.clear();
    fileUnreadable = false;
    storeLoadsEmpty = false;
    saves = 0;
    loads = 0;
    fileCorrupt = false;
    reloadHeals = false;
    saveGate = null;
    tornWhileSaving = false;
  });

  it('reads null only when the file is provably absent', async () => {
    expect(await readNativeRefreshToken()).toBeNull();
    storeData.set('refresh_token', 'tok');
    expect(await readNativeRefreshToken()).toBe('tok');
  });

  it('throws a typed error instead of null when the file cannot be read', async () => {
    storeData.set('refresh_token', 'tok');
    fileUnreadable = true;
    const err = await readNativeRefreshToken().catch((e) => e);
    expect(err).toBeInstanceOf(NativeCredentialUnreadableError);
  });

  it('refuses to park (no save of an unloaded map) and logs an error', async () => {
    storeData.set('refresh_token', 'tok');
    fileUnreadable = true;
    storeLoadsEmpty = true; // what the plugin would hold after its swallowed failed load
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(parkNativeRefreshTokenForRevocation()).rejects.toBeInstanceOf(
      NativeCredentialUnreadableError
    );

    expect(saves).toBe(0);
    expect(storeData.get('refresh_token')).toBe('tok');
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('refuses to write while the file is unreadable', async () => {
    fileUnreadable = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(writeNativeRefreshToken('new')).rejects.toBeInstanceOf(
      NativeCredentialUnreadableError
    );
    expect(saves).toBe(0);
    vi.restoreAllMocks();
  });

  it('maps a corrupt file to null in the read and to lost in the cause (it is final)', async () => {
    fileCorrupt = true;
    expect(await readNativeRefreshToken()).toBeNull();
    expect(await whyNoNativeRefreshToken()).toBe('lost');
  });

  it('never opens the plugin store to read (its load is what swallows the failure)', async () => {
    storeData.set('refresh_token', 'tok');
    await readNativeRefreshToken();
    await whyNoNativeRefreshToken();
    expect(loads).toBe(0);
  });

  it('a read issued during a pending write waits for it, so it never reads a torn file', async () => {
    storeData.set('refresh_token', 'old');
    let release: () => void = () => {};
    saveGate = new Promise<void>((resolve) => (release = resolve));
    const writing = writeNativeRefreshToken('new');
    await vi.waitFor(() => expect(tornWhileSaving).toBe(true));
    let settled = false;
    const reading = readNativeRefreshToken().then((t) => {
      settled = true;
      return t;
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toBe(false); // without the queue it answered null from the torn file
    release();
    await writing;
    await expect(reading).resolves.toBe('new');
  });

  it('reloads a store that disagrees once, and goes on when it then agrees', async () => {
    storeData.set('refresh_token', 'tok');
    storeLoadsEmpty = true;
    reloadHeals = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(parkNativeRefreshTokenForRevocation()).resolves.toBe('tok');
    expect(saves).toBe(1);
    vi.restoreAllMocks();
  });

  it('refuses when the opened store disagrees with a readable file (it did not load)', async () => {
    storeData.set('refresh_token', 'tok');
    storeLoadsEmpty = true; // the file reads, the plugin's own load did not, and a reload does not help
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(parkNativeRefreshTokenForRevocation()).rejects.toBeInstanceOf(
      NativeCredentialUnreadableError
    );
    expect(saves).toBe(0);
    vi.restoreAllMocks();
  });
});

describe('a sign-out parks the credential until the server answers', () => {
  afterEach(() => {
    storeData.clear();
    storeLoadsEmpty = false;
    saves = 0;
  });

  it('moves the live credential into its own pending record, in one save', async () => {
    storeData.set('refresh_token', 'tok');
    saves = 0;
    expect(await parkNativeRefreshTokenForRevocation()).toBe('tok');
    expect(saves).toBe(1);
    expect(storeData.has('refresh_token')).toBe(false);
    expect(storeData.get('pending_revocations')).toEqual(['tok']);
    expect(await whyNoNativeRefreshToken()).toBe('signed-out');
    expect(await readPendingRevocations()).toEqual(['tok']);
  });

  it('keeps a new sign-in apart from the pending one: only the pending token is retried', async () => {
    storeData.set('refresh_token', 'old');
    await parkNativeRefreshTokenForRevocation();
    await writeNativeRefreshToken('new-session');
    expect(await readNativeRefreshToken()).toBe('new-session');
    expect(await readPendingRevocations()).toEqual(['old']);
    await settlePendingRevocation('old');
    expect(await readPendingRevocations()).toEqual([]);
    expect(storeData.has('pending_revocations')).toBe(false);
    expect(await readNativeRefreshToken()).toBe('new-session');
  });

  it('parks nothing when no credential is held', async () => {
    expect(await parkNativeRefreshTokenForRevocation()).toBeNull();
    expect(storeData.has('pending_revocations')).toBe(false);
  });

  it('refuses over an unreadable file, and never saves an empty map over a pending-only file', async () => {
    storeData.set('pending_revocations', ['p']);
    storeData.set('refresh_token_last_event', 'cleared');
    storeLoadsEmpty = true; // the plugin's swallowed failed load: {} although the file reads fine
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    saves = 0;
    await expect(settlePendingRevocation('p')).rejects.toBeInstanceOf(
      NativeCredentialUnreadableError
    );
    expect(saves).toBe(0);
    expect(storeData.get('pending_revocations')).toEqual(['p']);
    vi.restoreAllMocks();
  });
});
