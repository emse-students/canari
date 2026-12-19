// A background launch of the iOS app must not register: the registration sweeps the server's
// envelopes, and an extension that has not fetched them yet would lose them (content-free push WP-W5).
import {
  registrationWaitsForForeground,
  whenRegistrationMayGoOut,
  type OnScreenSource,
} from './registrationForeground';

/** An on-screen source the test flips, firing its edge like the shell's events do. */
function fakeSource(initial: boolean) {
  let on = initial;
  const listeners = new Set<(onScreen: boolean) => void>();
  const source: OnScreenSource = {
    isOnScreen: () => on,
    onChange: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    source,
    listeners,
    set(next: boolean) {
      on = next;
      for (const listener of listeners) listener(next);
    },
  };
}

describe('registrationWaitsForForeground', () => {
  it('holds iOS while the app is not on screen, and only iOS', () => {
    expect(registrationWaitsForForeground('ios', fakeSource(false).source)).toBe(true);
    expect(registrationWaitsForForeground('ios', fakeSource(true).source)).toBe(false);
    expect(registrationWaitsForForeground('android', fakeSource(false).source)).toBe(false);
  });

  it('holds a background launch whose page says visible but the native state says off screen', () => {
    // The 1.11.3-alpha.1 defect: WKWebView reports visible, the shell says on screen false.
    vi.stubGlobal('document', { visibilityState: 'visible' });
    vi.stubGlobal('window', { __canariForeground: false });
    try {
      expect(registrationWaitsForForeground('ios')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('whenRegistrationMayGoOut', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('releases an iOS registration only once the app is on screen, and stops listening', async () => {
    const app = fakeSource(false);
    let released = false;
    const gate = whenRegistrationMayGoOut('ios', app.source).then(() => {
      released = true;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    expect(app.listeners.size).toBe(1);

    // An edge that leaves the app off screen releases nothing.
    app.set(false);
    await Promise.resolve();
    expect(released).toBe(false);

    app.set(true);
    await gate;
    expect(released).toBe(true);
    expect(app.listeners.size).toBe(0);
  });

  it('never waits on Android, or on an iOS app already on screen', async () => {
    const off = fakeSource(false);
    await whenRegistrationMayGoOut('android', off.source);
    expect(off.listeners.size).toBe(0);
    const on = fakeSource(true);
    await whenRegistrationMayGoOut('ios', on.source);
    expect(on.listeners.size).toBe(0);
  });
});
