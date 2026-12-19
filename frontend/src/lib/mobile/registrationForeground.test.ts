// @vitest-environment happy-dom
// A background launch of the iOS app must not register: the registration sweeps the server's
// envelopes, and an extension that has not fetched them yet would lose them (content-free push WP-W5).
import {
  registrationWaitsForForeground,
  whenRegistrationMayGoOut,
  type VisibilitySource,
} from './registrationForeground';

/** A document double whose visibility the test flips, firing `visibilitychange` like the page does. */
function fakeDocument(initial: DocumentVisibilityState) {
  let state = initial;
  const listeners = new Set<() => void>();
  const doc: VisibilitySource = {
    get visibilityState() {
      return state;
    },
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  };
  return {
    doc,
    listeners,
    set(next: DocumentVisibilityState) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
}

describe('registrationWaitsForForeground', () => {
  it('holds iOS while the page is not visible, and only iOS', () => {
    expect(registrationWaitsForForeground('ios', { visibilityState: 'hidden' })).toBe(true);
    expect(registrationWaitsForForeground('ios', { visibilityState: 'visible' })).toBe(false);
    expect(registrationWaitsForForeground('android', { visibilityState: 'hidden' })).toBe(false);
  });
});

describe('whenRegistrationMayGoOut', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('releases an iOS registration only once the page becomes visible, and stops listening', async () => {
    const page = fakeDocument('hidden');
    let released = false;
    const gate = whenRegistrationMayGoOut('ios', page.doc).then(() => {
      released = true;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    expect(page.listeners.size).toBe(1);

    // A change that leaves the page hidden releases nothing.
    page.set('hidden');
    await Promise.resolve();
    expect(released).toBe(false);

    page.set('visible');
    await gate;
    expect(released).toBe(true);
    expect(page.listeners.size).toBe(0);
  });

  it('never waits on Android, or on an iOS page already visible', async () => {
    const hidden = fakeDocument('hidden');
    await whenRegistrationMayGoOut('android', hidden.doc);
    expect(hidden.listeners.size).toBe(0);
    const visible = fakeDocument('visible');
    await whenRegistrationMayGoOut('ios', visible.doc);
    expect(visible.listeners.size).toBe(0);
  });
});
