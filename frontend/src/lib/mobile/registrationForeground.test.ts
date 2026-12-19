// @vitest-environment happy-dom
// A background launch of the iOS app must not register: the registration sweeps the server's
// envelopes, and an extension that has not fetched them yet would lose them (content-free push WP-W5).
import { APP_FOREGROUND_EVENT } from '$lib/utils/appForeground';
import {
  registrationWaitsForForeground,
  whenRegistrationMayGoOut,
  type OnScreenSource,
} from './registrationForeground';
import type { AppScreenState } from '$lib/utils/appForeground';

/** A source the test flips, firing its edge like the shell's events do. */
function fakeSource(initial: AppScreenState) {
  let state = initial;
  const listeners = new Set<() => void>();
  const source: OnScreenSource = {
    state: () => state,
    onChange: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    source,
    listeners,
    set(next: AppScreenState) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
}

describe('registrationWaitsForForeground', () => {
  it('holds iOS unless the app is exactly on screen, and only iOS', () => {
    expect(registrationWaitsForForeground('ios', fakeSource(false).source)).toBe(true);
    expect(registrationWaitsForForeground('ios', fakeSource('unknown').source)).toBe(true);
    expect(registrationWaitsForForeground('ios', fakeSource(true).source)).toBe(false);
    expect(registrationWaitsForForeground('android', fakeSource(false).source)).toBe(false);
    expect(registrationWaitsForForeground('android', fakeSource('unknown').source)).toBe(false);
  });

  describe('against the real window flag', () => {
    afterEach(() => {
      delete (window as unknown as Record<string, unknown>).__canariForeground;
    });

    it('holds a background launch whose page says visible but the shell says off screen', () => {
      // The 1.11.3-alpha.1 defect: WKWebView reports visible, the shell says on screen false.
      expect(document.visibilityState).toBe('visible');
      (window as unknown as Record<string, unknown>).__canariForeground = false;
      expect(registrationWaitsForForeground('ios')).toBe(true);
    });

    it('holds while the shell has not published the flag at all (undefined)', () => {
      expect(registrationWaitsForForeground('ios')).toBe(true);
    });

    it('lets it out once the shell publishes true', () => {
      (window as unknown as Record<string, unknown>).__canariForeground = true;
      expect(registrationWaitsForForeground('ios')).toBe(false);
    });
  });
});

describe('whenRegistrationMayGoOut', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__canariForeground;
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

  it('holds on unknown, says so, and releases on the first publish of true', async () => {
    const app = fakeSource('unknown');
    let released = false;
    const gate = whenRegistrationMayGoOut('ios', app.source).then(() => {
      released = true;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    expect(vi.mocked(console.info).mock.calls[0]?.[0]).toContain('unknown');
    app.set(true);
    await gate;
    expect(released).toBe(true);
  });

  it('releases on the real shell event after the flag was absent', async () => {
    let released = false;
    const gate = whenRegistrationMayGoOut('ios').then(() => {
      released = true;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    // What CanariPublishForeground does: write the flag, then dispatch the event.
    (window as unknown as Record<string, unknown>).__canariForeground = true;
    window.dispatchEvent(
      new CustomEvent(APP_FOREGROUND_EVENT, { detail: { foreground: true, opening: null } })
    );
    await gate;
    expect(released).toBe(true);
  });

  it('shares one wait between concurrent registrations: one held line, one release line', async () => {
    const app = fakeSource(false);
    let released = 0;
    const first = whenRegistrationMayGoOut('ios', app.source).then(() => released++);
    const second = whenRegistrationMayGoOut('ios', app.source).then(() => released++);
    await Promise.resolve();
    expect(app.listeners.size).toBe(1);
    app.set(true);
    await Promise.all([first, second]);
    expect(released).toBe(2);
    const lines = vi.mocked(console.info).mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes('registration held'))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('the held iOS registration goes out'))).toHaveLength(1);
    // A later hold starts a fresh wait: the share does not outlive its release.
    app.set(false);
    void whenRegistrationMayGoOut('ios', app.source);
    expect(app.listeners.size).toBe(1);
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
