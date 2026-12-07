// @vitest-environment happy-dom
import {
  PROBE_DELAYS_AFTER_FAILURE_MS,
  PROBE_DELAYS_AFTER_ONLINE_MS,
  SLOW_ENTER_MS,
  SLOW_IN_FLIGHT_MS,
  connectivity,
} from './connectivity.svelte';
import { RequestDeadlineError } from '$lib/utils/requestDeadline';
import { TransportFailureError } from '$lib/utils/transportFailure';

describe('connectivity store', () => {
  beforeEach(() => {
    connectivity.reset();
  });

  it('is online until something proves otherwise', () => {
    expect(connectivity.isOffline).toBe(false);
  });

  it('reports offline when the server cannot be reached, even though the browser claims a link', () => {
    // The exact case navigator.onLine gets wrong: a captive portal, or a backend that is down.
    expect(connectivity.isOnline).toBe(true);
    connectivity.notifyServerUnreachable('test');
    expect(connectivity.isOnline).toBe(true);
    expect(connectivity.isOffline).toBe(true);
  });

  it('clears the offline state on the first request that reaches the server', () => {
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    expect(connectivity.isOffline).toBe(false);
  });

  it('notifies reconnect listeners exactly once when connectivity is regained', () => {
    const listener = vi.fn();
    connectivity.onReconnect(listener);

    connectivity.notifyServerUnreachable('test');
    expect(listener).not.toHaveBeenCalled();

    connectivity.notifyServerReachable();
    expect(listener).toHaveBeenCalledTimes(1);

    // Already online: a second success is not a reconnection and must not re-fire the sequence.
    connectivity.notifyServerReachable();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps running the other listeners when one throws', () => {
    const good = vi.fn();
    connectivity.onReconnect(() => {
      throw new Error('boom');
    });
    connectivity.onReconnect(good);

    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();

    expect(good).toHaveBeenCalledTimes(1);
  });

  it('stops notifying an unsubscribed listener', () => {
    const listener = vi.fn();
    const off = connectivity.onReconnect(listener);
    off();

    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('the slow state is derived from observed answers, and never stacks on offline', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    connectivity.reset();
  });
  afterEach(() => vi.useRealTimers());

  /** One request that takes `ms` to answer. */
  async function answerAfter(ms: number): Promise<void> {
    const r = connectivity.trackRequest();
    await vi.advanceTimersByTimeAsync(ms);
    r.answered();
  }

  it('is not slow on a good link', async () => {
    for (let i = 0; i < 6; i++) await answerAfter(100);
    expect(connectivity.slow).toBe(false);
  });

  it('enters slow once the FLOOR of recent answers passes the threshold, not on outliers', async () => {
    await answerAfter(100);
    await answerAfter(SLOW_ENTER_MS * 3);
    await answerAfter(SLOW_ENTER_MS * 3);
    // Heavy server-side calls lift the average, never the floor while one cheap call answers fast.
    expect(connectivity.latencyMs).toBe(100);
    expect(connectivity.slow).toBe(false);
    for (let i = 0; i < 5; i++) await answerAfter(SLOW_ENTER_MS + 500);
    expect(connectivity.slow).toBe(true);
  });

  it('heavy routes interleaved with cheap ones never accuse the link (the Mi 9T 784 ms case)', async () => {
    for (let i = 0; i < 20; i++) {
      await answerAfter(1200);
      await answerAfter(1200);
      await answerAfter(40);
    }
    expect(connectivity.slow).toBe(false);
  });

  it('clears when answers come back quickly (hysteresis: not at the entry threshold)', async () => {
    for (let i = 0; i < 6; i++) await answerAfter(2500);
    expect(connectivity.slow).toBe(true);
    for (let i = 0; i < 6; i++) await answerAfter(100);
    expect(connectivity.slow).toBe(false);
  });

  it('a request unanswered past the in-flight threshold flags slow before any answer, and clears when it settles', async () => {
    const r = connectivity.trackRequest();
    await vi.advanceTimersByTimeAsync(SLOW_IN_FLIGHT_MS + 10);
    expect(connectivity.slow).toBe(true);
    r.answered(false);
    expect(connectivity.slow).toBe(false);
  });

  it('a slow route does not accuse the link while other calls are being answered', async () => {
    const heavy = connectivity.trackRequest();
    await vi.advanceTimersByTimeAsync(2_000);
    connectivity.trackRequest().answered();
    await vi.advanceTimersByTimeAsync(SLOW_IN_FLIGHT_MS * 3);
    expect(connectivity.slow).toBe(false);
    heavy.answered(false);
  });

  it('an unproven answer (a live segment, a 204) beside a slow route keeps the in-flight hint quiet', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const heavy = connectivity.trackRequest();
    await vi.advanceTimersByTimeAsync(2_000);
    connectivity.trackRequest().unproven('GET /segment answered 200 with video/mp2t');
    await vi.advanceTimersByTimeAsync(SLOW_IN_FLIGHT_MS * 3);
    expect(connectivity.slow).toBe(false);
    heavy.answered(false);
    debug.mockRestore();
  });

  it('a transfer (a body mostly upload time) never arms the in-flight hint, yet still settles cleanly', async () => {
    const r = connectivity.trackRequest({ transfer: true });
    await vi.advanceTimersByTimeAsync(SLOW_IN_FLIGHT_MS * 3);
    expect(connectivity.slow).toBe(false);
    r.answered(false);
    expect(connectivity.slow).toBe(false);
  });

  it('a timer that fired far behind its schedule blames the device, not the link', async () => {
    const r = connectivity.trackRequest();
    // The renderer thread was busy: the wall clock ran ahead of the timer by seconds.
    vi.setSystemTime(Date.now() + 4_000);
    await vi.advanceTimersByTimeAsync(SLOW_IN_FLIGHT_MS + 10);
    expect(connectivity.slow).toBe(false);
    // Still unanswered a full threshold later: the link, not the device, is now the suspect.
    await vi.advanceTimersByTimeAsync(SLOW_IN_FLIGHT_MS + 10);
    expect(connectivity.slow).toBe(true);
    r.answered(false);
  });

  it('is never slow while offline: the two hints do not stack', async () => {
    const r = connectivity.trackRequest();
    await vi.advanceTimersByTimeAsync(SLOW_IN_FLIGHT_MS + 10);
    expect(connectivity.slow).toBe(true);
    connectivity.notifyServerUnreachable('test');
    expect(connectivity.slow).toBe(false);
    r.failed(new TypeError('Failed to fetch'));
    expect(connectivity.slow).toBe(false);
  });

  it('one deadline expiry is a stall, two in a row are unreachable, an answer resets the count', () => {
    const stall = () =>
      connectivity.trackRequest().failed(new RequestDeadlineError('read', 20000, 'GET', '/a', 0));
    stall();
    expect(connectivity.isOffline).toBe(false);
    connectivity.trackRequest().answered();
    stall();
    expect(connectivity.isOffline).toBe(false);
    stall();
    expect(connectivity.isOffline).toBe(true);
  });

  it('the verdict line states its evidence: two deadlines, or the type of the transport failure', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const verdicts = () =>
      log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('server unreachable'));
    const stall = () =>
      connectivity.trackRequest().failed(new RequestDeadlineError('read', 20000, 'GET', '/a', 0));
    stall();
    stall();
    expect(verdicts()).toEqual([
      '[CONNECTIVITY] server unreachable (2 request deadlines in a row)',
    ]);
    connectivity.notifyServerReachable();
    connectivity.trackRequest().failed(new TransportFailureError(new TypeError('Failed to fetch')));
    expect(verdicts().at(-1)).toBe(
      '[CONNECTIVITY] server unreachable (transport failure: TypeError)'
    );
    vi.restoreAllMocks();
  });

  it('a deadline that expired while other answers arrived is a slow link, never an unreachable one', async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const deadline = () => new RequestDeadlineError('read', 20000, 'GET', '/a', 0);
      // Production 1.6.10 on 250 kbps: reads queue behind transfers and expire, yet answers keep coming.
      for (let i = 0; i < 4; i++) {
        const waiting = connectivity.trackRequest();
        await vi.advanceTimersByTimeAsync(100);
        connectivity.trackRequest().answered();
        await vi.advanceTimersByTimeAsync(100);
        waiting.failed(deadline());
      }
      expect(connectivity.isOffline).toBe(false);
      expect(warn.mock.calls.some((c) => String(c[0]).includes('slow, not unreachable'))).toBe(
        true
      );
      // A real transport failure is still evidence, whatever answered before it.
      const waiting = connectivity.trackRequest();
      await vi.advanceTimersByTimeAsync(100);
      connectivity.trackRequest().answered();
      waiting.failed(new TransportFailureError(new TypeError('Failed to fetch')));
      expect(connectivity.isOffline).toBe(true);
      warn.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('an answer from before a Wi-Fi cut is not "answers arrived meanwhile" (Mi 9T, 2026-11-14)', async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const waiting = connectivity.trackRequest();
      await vi.advanceTimersByTimeAsync(100);
      connectivity.trackRequest().answered();
      // The radio goes down here: the offline transition opens a new link epoch.
      window.dispatchEvent(new Event('offline'));
      await vi.advanceTimersByTimeAsync(20_000);
      waiting.failed(new RequestDeadlineError('read', 20000, 'GET', '/a', 0));
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('answers arrived meanwhile'))).toBe(false);
      expect(lines.some((l) => l.includes('(stall 1/2)'))).toBe(true);
      warn.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a narrow link answering every 8 s through two 20 s reads is slow, never unreachable', async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      for (let read = 0; read < 2; read++) {
        const waiting = connectivity.trackRequest();
        for (let i = 0; i < 2; i++) {
          await vi.advanceTimersByTimeAsync(8_000);
          connectivity.trackRequest().answered();
        }
        await vi.advanceTimersByTimeAsync(4_000);
        waiting.failed(new RequestDeadlineError('read', 20000, 'GET', '/a', 0));
      }
      expect(connectivity.isOffline).toBe(false);
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.filter((l) => l.includes('slow, not unreachable'))).toHaveLength(2);
      warn.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  // Read on Android 1.5.3 (2026-10-31): "(stall 3/2)", "(stall 4/2)" - a count past its own limit.
  it('never counts past its limit: a stall once unreachable is said as such, and the count restarts with the server', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stall = () =>
      connectivity.trackRequest().failed(new RequestDeadlineError('read', 20000, 'GET', '/a', 0));
    for (let i = 0; i < 5; i++) stall();
    expect(connectivity.isOffline).toBe(true);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes('(stall 1/2)'))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('(stall 2/2)'))).toHaveLength(1);
    // Said once for the spell, however many deadlines expire inside it (3 of the 5 here).
    expect(lines.filter((l) => l.includes('(server already unreachable)'))).toHaveLength(1);
    expect(lines.some((l) => /stall [3-9]\/2/.test(l))).toBe(false);
    // Back by an answer that did not go through `trackRequest` (a socket): a fresh count of two.
    connectivity.notifyServerReachable();
    stall();
    expect(connectivity.isOffline).toBe(false);
    stall();
    expect(connectivity.isOffline).toBe(true);
    warn.mockRestore();
  });

  it('says "already unreachable" once per spell and counts the rest on the line that closes it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const stall = () =>
      connectivity.trackRequest().failed(new RequestDeadlineError('read', 20000, 'GET', '/a', 0));
    const already = () =>
      warn.mock.calls.filter((c) => String(c[0]).includes('(server already unreachable)')).length;
    stall();
    stall(); // verdict reached
    stall();
    stall();
    stall(); // three deadlines inside the spell
    expect(already()).toBe(1);
    connectivity.notifyServerReachable();
    const closing = log.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.includes('reachable again'));
    expect(closing).toHaveLength(1);
    expect(closing[0]).toContain('2 more request deadline(s)');
    // The next spell speaks again, once.
    stall();
    stall();
    stall();
    stall();
    expect(already()).toBe(2);
    warn.mockRestore();
    log.mockRestore();
  });

  it('an unproven answer restarts the stall count without moving reachability either way', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stall = () =>
      connectivity.trackRequest().failed(new RequestDeadlineError('read', 20000, 'GET', '/a', 0));
    stall();
    connectivity.trackRequest().unproven('GET /segment answered 204 with no content type');
    stall();
    expect(connectivity.isOffline).toBe(false);
    // And while unreachable, the same answer does not bring the server back.
    stall();
    expect(connectivity.isOffline).toBe(true);
    connectivity.trackRequest().unproven('GET /x answered 511 with text/html');
    expect(connectivity.isOffline).toBe(true);
    debug.mockRestore();
    warn.mockRestore();
  });

  it('a cancellation is neither a stall nor a transport failure', () => {
    for (let i = 0; i < 4; i++)
      connectivity.trackRequest().failed(new DOMException('aborted', 'AbortError'));
    expect(connectivity.isOffline).toBe(false);
  });
});

describe('prompt resume: the store asks the server instead of waiting to be told (WP-OFF-6)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    connectivity.reset();
    // Installs the window listeners; `reset` clears everything but them.
    connectivity.notifyServerReachable();
  });
  afterEach(() => vi.useRealTimers());

  const online = () => window.dispatchEvent(new Event('online'));

  it('on `online` while unreachable, probes AT ONCE and fires reconnect listeners when it answers', async () => {
    const probe = vi.fn(async () => {
      connectivity.notifyServerReachable();
      return true;
    });
    connectivity.setReachabilityProbe(probe);
    const listener = vi.fn();
    connectivity.onReconnect(listener);
    connectivity.notifyServerUnreachable('test');
    window.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(10_000);
    probe.mockClear();
    listener.mockClear();

    online();
    await vi.advanceTimersByTimeAsync(0);
    // The `online` hint runs NO listener (a link not yet proven is a spent reconnect); the probe,
    // sent in the same breath, earns the ONE emit of the episode - no unrelated request needed.
    expect(probe).toHaveBeenCalledTimes(1);
    expect(connectivity.isOffline).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('an `online` hint alone emits no reconnect while the probe has no answer, and one emit follows the first answer', async () => {
    const probe = vi.fn(async () => false);
    connectivity.setReachabilityProbe(probe);
    const listener = vi.fn();
    connectivity.onReconnect(listener);
    connectivity.notifyServerUnreachable('test');
    window.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(60_000);
    listener.mockClear();
    const before = connectivity.reconnectCount;

    online();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(listener).not.toHaveBeenCalled();
    expect(connectivity.reconnectCount).toBe(before);

    connectivity.notifyServerReachable();
    connectivity.notifyServerReachable();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(connectivity.reconnectCount).toBe(before + 1);
  });

  it('a link the browser called offline but no request ever failed still emits exactly once, on its first answer', async () => {
    const probe = vi.fn(async () => {
      connectivity.notifyServerReachable();
      return true;
    });
    connectivity.setReachabilityProbe(probe);
    const listener = vi.fn();
    connectivity.onReconnect(listener);
    window.dispatchEvent(new Event('offline'));
    listener.mockClear();

    online();
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
    connectivity.notifyServerReachable();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('is bounded: a server that never answers gets exactly the planned probes, then silence', async () => {
    const probe = vi.fn(async () => false);
    connectivity.setReachabilityProbe(probe);
    connectivity.notifyServerUnreachable('test');
    window.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(60_000);
    probe.mockClear();

    online();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(probe).toHaveBeenCalledTimes(PROBE_DELAYS_AFTER_ONLINE_MS.length);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(probe).toHaveBeenCalledTimes(PROBE_DELAYS_AFTER_ONLINE_MS.length);
  });

  it('is single-flight: a flapping link joins the running probe instead of starting another', async () => {
    const probe = vi.fn(async () => false);
    connectivity.setReachabilityProbe(probe);
    connectivity.notifyServerUnreachable('test');
    window.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(60_000);
    probe.mockClear();

    online();
    online();
    online();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(probe).toHaveBeenCalledTimes(PROBE_DELAYS_AFTER_ONLINE_MS.length);
  });

  it('stops asking as soon as something else answered', async () => {
    const probe = vi.fn(async () => false);
    connectivity.setReachabilityProbe(probe);
    connectivity.notifyServerUnreachable('test');
    window.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(60_000);
    probe.mockClear();

    online();
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(1);
    connectivity.notifyServerReachable();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('a transport failure with the browser still online starts a probe after a pause, never immediately', async () => {
    const probe = vi.fn(async () => {
      connectivity.notifyServerReachable();
      return true;
    });
    connectivity.setReachabilityProbe(probe);
    connectivity.notifyServerUnreachable('test');
    await vi.advanceTimersByTimeAsync(500);
    expect(probe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(connectivity.isOffline).toBe(false);
  });

  /** The Android activity's foreground flag and event (`utils/appForeground.ts`). */
  const setForeground = (foreground: boolean) => {
    (window as unknown as Record<string, unknown>).__canariForeground = foreground;
    window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
  };

  // Android 1.5.3 (2026-10-31): probes kept leaving after the app paused.
  it('on a phone, never probes while the app is off screen, and probes afresh when it comes back', async () => {
    try {
      const probe = vi.fn(async () => false);
      connectivity.setReachabilityProbe(probe);
      connectivity.setProbePausesOffScreen(true);
      setForeground(false);
      connectivity.notifyServerUnreachable('test');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(probe).not.toHaveBeenCalled();

      probe.mockImplementation(async () => {
        connectivity.notifyServerReachable();
        return true;
      });
      setForeground(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(connectivity.isOffline).toBe(false);
    } finally {
      delete (window as unknown as Record<string, unknown>).__canariForeground;
    }
  });

  it('an app resume while a reconnect is owed emits once, on the answer', async () => {
    try {
      const probe = vi.fn(async () => false);
      connectivity.setReachabilityProbe(probe);
      connectivity.setProbePausesOffScreen(true);
      const listener = vi.fn();
      connectivity.onReconnect(listener);
      window.dispatchEvent(new Event('offline'));
      setForeground(false);
      online();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(probe).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();

      probe.mockImplementation(async () => {
        connectivity.notifyServerReachable();
        return true;
      });
      setForeground(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      delete (window as unknown as Record<string, unknown>).__canariForeground;
    }
  });

  it('an online hint then an answered request that is NOT the probe emits once (guards the `|| reconnectOwed` term)', async () => {
    // The browser said offline but no request ever failed: `isOffline` is false after the hint, so
    // only `reconnectOwed` tells `notifyServerReachable` this answer closes an episode.
    const probe = vi.fn(async () => false);
    connectivity.setReachabilityProbe(probe);
    const listener = vi.fn();
    connectivity.onReconnect(listener);
    window.dispatchEvent(new Event('offline'));
    online();
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).not.toHaveBeenCalled();

    connectivity.trackRequest().answered(true);
    expect(listener).toHaveBeenCalledTimes(1);
    connectivity.trackRequest().answered(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  // Review F10 of #2830: a web or desktop tab is not paused by its OS, so it keeps probing.
  it('in a web or desktop tab, probes on while the tab is hidden', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      const probe = vi.fn(async () => false);
      connectivity.setReachabilityProbe(probe);
      connectivity.notifyServerUnreachable('test');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(probe).toHaveBeenCalledTimes(PROBE_DELAYS_AFTER_FAILURE_MS.length);
    } finally {
      visibility.mockRestore();
    }
  });

  it('on a phone, stops a resume already probing when the app leaves the screen', async () => {
    try {
      const probe = vi.fn(async () => false);
      connectivity.setReachabilityProbe(probe);
      connectivity.setProbePausesOffScreen(true);
      connectivity.notifyServerUnreachable('test');
      await vi.advanceTimersByTimeAsync(1_500);
      expect(probe).toHaveBeenCalledTimes(1);
      setForeground(false);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(probe).toHaveBeenCalledTimes(1);
      // Back on screen with the server found meanwhile: nothing is owed any more.
      connectivity.notifyServerReachable();
      setForeground(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(probe).toHaveBeenCalledTimes(1);
    } finally {
      delete (window as unknown as Record<string, unknown>).__canariForeground;
    }
  });

  it('does not probe into a link the browser itself reports dead', async () => {
    const probe = vi.fn(async () => true);
    connectivity.setReachabilityProbe(probe);
    window.dispatchEvent(new Event('offline'));
    connectivity.notifyServerUnreachable('test');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('two HTTP stacks, one verdict (Android log of 2026-11-25)', () => {
  beforeEach(() => {
    connectivity.reset();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const answerOn = (stack: 'webview' | 'plugin') => {
    const tracked = connectivity.trackRequest();
    tracked.answered(true, stack);
  };

  it('a read the WebView answers does not lift a verdict the plugin earned, and no flush follows', () => {
    const listener = vi.fn();
    connectivity.onReconnect(listener);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    const send = connectivity.trackRequest();
    send.failed(new TransportFailureError('error sending request', undefined, 'plugin'));
    expect(connectivity.isOffline).toBe(true);

    answerOn('webview');
    answerOn('webview');
    expect(connectivity.isOffline).toBe(true);
    expect(listener).not.toHaveBeenCalled();

    // The plugin's own answer lifts it, ONCE, and the closing line counts what did not.
    answerOn('plugin');
    expect(connectivity.isOffline).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes('server unreachable'))).toHaveLength(1);
    expect(lines.find((l) => l.includes('server reachable again'))).toContain(
      '2 answer(s) from the webview stack did not lift it'
    );
    log.mockRestore();
  });

  it('probes THROUGH the stack that earned the verdict', async () => {
    const probe = vi.fn(async (stack?: 'webview' | 'plugin') => {
      answerOn(stack ?? 'webview');
      return true;
    });
    connectivity.setReachabilityProbe(probe);
    connectivity.trackRequest().failed(new TransportFailureError('refused', undefined, 'plugin'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(probe).toHaveBeenCalledWith('plugin');
    expect(connectivity.isOffline).toBe(false);
  });

  it('an answer on the other stack re-asks the failed one once its run is spent, so it never stays offline', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    let pluginUp = false;
    const probe = vi.fn(async (stack?: 'webview' | 'plugin') => {
      if (stack === 'plugin' && !pluginUp) return false;
      answerOn(stack ?? 'webview');
      return true;
    });
    connectivity.setReachabilityProbe(probe);
    connectivity.trackRequest().failed(new TransportFailureError('refused', undefined, 'plugin'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(probe).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledTimes(1);

    // Still down: a read re-arms one run, spent again, said at debug this time.
    answerOn('webview');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(probe).toHaveBeenCalledTimes(8);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('on the plugin stack'));
    expect(connectivity.isOffline).toBe(true);

    // The plugin is back: the next read re-asks it, and its own answer lifts the verdict.
    pluginUp = true;
    answerOn('webview');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(probe).toHaveBeenLastCalledWith('plugin');
    expect(connectivity.isOffline).toBe(false);
  });

  it('an answer with no stack (the web build, one stack) lifts as it always did', () => {
    connectivity.trackRequest().failed(new TransportFailureError('refused'));
    connectivity.trackRequest().answered();
    expect(connectivity.isOffline).toBe(false);
  });
});
