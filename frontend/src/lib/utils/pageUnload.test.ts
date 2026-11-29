// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  conformNativeFetch,
  isTransportFailure,
  TransportFailureError,
} from '$lib/utils/transportFailure';
import {
  isPageLeaving,
  PageUnloadAbortError,
  resetPageLeavingForTests,
} from '$lib/utils/pageUnload';

/** A rejection is observed after the microtasks and one task of the event loop. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** Fires `beforeunload`; `cancel` makes it the event a prompting handler leaves behind. */
function beforeUnload(cancel: 'none' | 'prevent' | 'returnValue' = 'none'): void {
  const ev = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
  if (cancel === 'returnValue') Object.defineProperty(ev, 'returnValue', { value: 'unsaved' });
  if (cancel === 'prevent')
    window.addEventListener('beforeunload', (e) => e.preventDefault(), { once: true });
  window.dispatchEvent(ev);
}

/** Starts a request the engine cuts with the transport shape, and records how it ends. */
function cutRequest(): { outcome: () => unknown } {
  let outcome: unknown = 'pending';
  void conformNativeFetch(vi.fn().mockRejectedValue(new TypeError('NetworkError')))(
    'https://x/api'
  ).then(
    () => (outcome = 'resolved'),
    (e: unknown) => (outcome = e)
  );
  return { outcome: () => outcome };
}

/**
 * A RELOAD IS NOT THE SERVER GOING AWAY (owner web log `1.8.3`, 2026-11-28 21:03:12): Firefox cut a
 * reloading tab's own requests with the transport shape, and the tab reported the server unreachable
 * plus four W/E lines. The fact is `beforeunload`, read where the rejection is typed - and lifted by
 * any proof the page stayed, or a cancelled unload would hold every later failure for ever.
 */
describe('a request the page cancelled by leaving', () => {
  beforeEach(() => resetPageLeavingForTests());

  it('is held while the document leaves, and never typed as a transport failure', async () => {
    beforeUnload();
    const req = cutRequest();
    await settle();
    expect(req.outcome()).toBe('pending');

    // Restored by the back/forward cache: its readers exist again and learn the request got no answer.
    const shown = new Event('pageshow');
    Object.defineProperty(shown, 'persisted', { value: true });
    window.dispatchEvent(shown);
    await settle();
    expect(req.outcome()).toBeInstanceOf(PageUnloadAbortError);
    expect(isTransportFailure(req.outcome())).toBe(false);
  });

  it('types a failure as transport when the page never left', async () => {
    const failure = await conformNativeFetch(vi.fn().mockRejectedValue(new TypeError('x')))(
      'https://x/api'
    ).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TransportFailureError);
  });

  it.each(['prevent', 'returnValue'] as const)(
    'reports a later failure after a CANCELLED unload (%s)',
    async (cancel) => {
      beforeUnload(cancel);
      expect(isPageLeaving()).toBe(false);
      const failure = await conformNativeFetch(vi.fn().mockRejectedValue(new TypeError('x')))(
        'https://x/api'
      ).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(TransportFailureError);
    }
  );

  it('lets a held request go as a transport failure once the member acts on the page (mailto)', async () => {
    beforeUnload();
    const req = cutRequest();
    await settle();
    expect(req.outcome()).toBe('pending');

    window.dispatchEvent(new Event('pointerdown'));
    await settle();
    expect(req.outcome()).toBeInstanceOf(TransportFailureError);
    expect(isPageLeaving()).toBe(false);
  });

  it('reads an answer to a request STARTED after the event as proof of staying, never one begun before', async () => {
    let answerEarly: (r: Response) => void = () => {};
    const early = conformNativeFetch(vi.fn(() => new Promise<Response>((r) => (answerEarly = r))))(
      'https://x/early'
    );
    beforeUnload();
    answerEarly(new Response('ok'));
    await early;
    expect(isPageLeaving()).toBe(true);

    await conformNativeFetch(vi.fn().mockResolvedValue(new Response('ok')))('https://x/late');
    expect(isPageLeaving()).toBe(false);
  });

  it('lifts the fact when the page becomes visible again', () => {
    beforeUnload();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(isPageLeaving()).toBe(false);
  });
});
