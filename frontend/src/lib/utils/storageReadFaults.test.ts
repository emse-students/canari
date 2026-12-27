// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetBrowserStorageReports, sessionStorageOrNull } from './browserStorage';
import { readPersistedPendingAcks } from '$lib/mls-client/ackRetry';
import { permissionPromptShown } from '$lib/services/notificationReport';
import { personalLayerWasLost } from '$lib/timetable/personalLayerLost';
import { isDeviceKeyPersistenceEnabled } from './deviceKeyVault';

/** A storage that refuses every call, as a full or blocked origin does. */
function refusingStorage(name: string): Storage {
  const refuse = () => {
    throw new DOMException('refused', name);
  };
  return { getItem: refuse, setItem: refuse, removeItem: refuse } as unknown as Storage;
}

beforeEach(() => resetBrowserStorageReports());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('storage READS that fail leave a typed line and answer their fallback', () => {
  it('the pending acks, the stay-signed-in flag, the prompt mark and the lost-layer mark', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('sessionStorage', refusingStorage('InvalidStateError'));
    vi.stubGlobal('localStorage', refusingStorage('InvalidStateError'));
    expect(readPersistedPendingAcks()).toBeNull();
    expect(isDeviceKeyPersistenceEnabled()).toBe(false);
    expect(permissionPromptShown()).toBe(false);
    expect(personalLayerWasLost('u1')).toBe(false);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes('opening sessionStorage'))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('reading the stay-signed-in flag'))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('reading the permission-prompt mark'))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('reading the dropped-snapshot mark'))).toHaveLength(1);
  });

  it('a malformed pending-ack record is told apart from a refused storage', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sessionStorage.setItem('canari_pending_message_acks', '{not json');
    expect(readPersistedPendingAcks()).toBeNull();
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes('not JSON'))).toBe(true);
    expect(lines.some((l) => l.includes('reading the pending acks'))).toBe(false);
    sessionStorage.clear();
  });

  it('a blocked sessionStorage opens as null and a working one as itself', () => {
    expect(sessionStorageOrNull('T')).toBe(sessionStorage);
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.stubGlobal('sessionStorage', refusingStorage('SecurityError'));
    expect(sessionStorageOrNull('T')).toBeNull();
  });
});

describe('a sessionStorage whose getter throws does not break module evaluation', () => {
  it('tabCommitDelegation and ackRetry load and answer their fallbacks', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.stubGlobal('sessionStorage', undefined);
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    vi.resetModules();
    try {
      const delegation = await import('$lib/utils/chat/tabCommitDelegation');
      expect(delegation.carriedTabCommitRequester()).toBeNull();
      const ack = await import('$lib/mls-client/ackRetry');
      expect(ack.readPersistedPendingAcks()).toBeNull();
    } finally {
      Reflect.deleteProperty(globalThis, 'sessionStorage');
    }
  });
});
