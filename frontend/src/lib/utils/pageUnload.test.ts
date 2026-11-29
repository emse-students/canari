// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  conformNativeFetch,
  isTransportFailure,
  TransportFailureError,
} from '$lib/utils/transportFailure';
import {
  isPageLeaving,
  onPageDeparture,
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

/** Fires the `pagehide` of a document that is discarded (not kept in the back/forward cache). */
function pageHide(): void {
  const ev = new Event('pagehide');
  Object.defineProperty(ev, 'persisted', { value: false });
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

  it('keeps holding when the unload was prevented and the page left anyway (pagehide)', async () => {
    // The member answered "Leave" to the prompt, or the engine skipped it without user activation:
    // the event carries `defaultPrevented` and the document goes all the same.
    beforeUnload('prevent');
    expect(isPageLeaving()).toBe(true);
    const req = cutRequest();
    pageHide();
    window.dispatchEvent(new Event('pointerdown')); // a dying document hears nothing that lifts
    await settle();

    expect(req.outcome()).toBe('pending');
    expect(isPageLeaving()).toBe(true);
  });

  it('reports a failure once a cancelled unload is followed by the member acting on the page', async () => {
    beforeUnload('returnValue');
    window.dispatchEvent(new Event('keydown'));
    const failure = await conformNativeFetch(vi.fn().mockRejectedValue(new TypeError('x')))(
      'https://x/api'
    ).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TransportFailureError);
  });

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

  it('stays held when a request started during a real navigation is answered', async () => {
    // The old document keeps running - and booting - until the new one commits: an answer in that
    // window says nothing about staying (the leader-promotion reload of the 1.8.3 log).
    beforeUnload();
    const req = cutRequest();
    await conformNativeFetch(vi.fn().mockResolvedValue(new Response('ok')))('https://x/late');
    await settle();

    expect(isPageLeaving()).toBe(true);
    expect(req.outcome()).toBe('pending');
  });

  it('changes nothing on a pagehide that no beforeunload announced', async () => {
    expect(isPageLeaving()).toBe(false);
    pageHide();
    expect(isPageLeaving()).toBe(false);

    const failure = await conformNativeFetch(vi.fn().mockRejectedValue(new TypeError('x')))(
      'https://x/api'
    ).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TransportFailureError);
  });

  it('is lifted from LEFT by any pageshow, persisted or not', async () => {
    beforeUnload();
    const req = cutRequest();
    pageHide();
    await settle();
    expect(req.outcome()).toBe('pending');

    const shown = new Event('pageshow');
    Object.defineProperty(shown, 'persisted', { value: false });
    window.dispatchEvent(shown);
    await settle();

    expect(isPageLeaving()).toBe(false);
    expect(req.outcome()).toBeInstanceOf(TransportFailureError);
  });

  it('lifts the fact when the page becomes visible again', () => {
    beforeUnload();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(isPageLeaving()).toBe(false);
  });
});

/**
 * WHAT ONLY A LIVING DOCUMENT MAY HOLD (the tab leader's lock) is told the departure from this one
 * model: `beforeunload` is only maybe-leaving; `left` is the `pagehide` after it; and any proof the page
 * stayed is told, saying whether it lifted a departure that was certain.
 */
describe('the page departure told to its listeners', () => {
  beforeEach(() => resetPageLeavingForTests());

  it('tells maybe-leaving at beforeunload, stayed at input, left only at the pagehide after it, and stayed-from-left at a pageshow', () => {
    const told: string[] = [];
    const stop = onPageDeparture({
      maybeLeaving: () => told.push('maybeLeaving'),
      left: () => told.push('left'),
      stayed: (fromLeft) => told.push(fromLeft ? 'stayed-from-left' : 'stayed'),
    });
    try {
      beforeUnload('prevent');
      window.dispatchEvent(new Event('pointerdown'));
      expect(told).toEqual(['maybeLeaving', 'stayed']);

      // A `pagehide` no `beforeunload` announced is no departure.
      pageHide();
      expect(told).toEqual(['maybeLeaving', 'stayed']);

      beforeUnload();
      pageHide();
      expect(told.slice(2)).toEqual(['maybeLeaving', 'left']);

      window.dispatchEvent(new Event('pageshow'));
      expect(told.slice(4)).toEqual(['stayed-from-left']);
    } finally {
      stop();
    }
  });

  it('isolates its listeners: one that throws does not keep the next from hearing it', () => {
    const told: string[] = [];
    const stopA = onPageDeparture({
      left: () => {
        throw new Error('boom');
      },
    });
    const stopB = onPageDeparture({ left: () => told.push('left') });
    try {
      beforeUnload();
      pageHide();
      expect(told).toEqual(['left']);
    } finally {
      stopA();
      stopB();
    }
  });
});
