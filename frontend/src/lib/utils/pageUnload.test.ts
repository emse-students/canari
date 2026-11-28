// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  conformNativeFetch,
  isTransportFailure,
  TransportFailureError,
} from '$lib/utils/transportFailure';
import { PageUnloadAbortError, resetPageLeavingForTests } from '$lib/utils/pageUnload';

/** A rejection is observed after the microtasks and one task of the event loop. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/**
 * A RELOAD IS NOT THE SERVER GOING AWAY (owner web log `1.8.3`, 2026-11-28 21:03:12): Firefox cut a
 * reloading tab's own requests with the transport shape, and the tab reported the server unreachable
 * plus four W/E lines. The fact is `beforeunload`, read where the rejection is typed.
 */
describe('a request the page cancelled by leaving', () => {
  it('is held while the document leaves, and never typed as a transport failure', async () => {
    resetPageLeavingForTests();
    window.dispatchEvent(new Event('beforeunload'));
    let outcome: unknown = 'pending';
    void conformNativeFetch(vi.fn().mockRejectedValue(new TypeError('NetworkError')))(
      'https://x/api'
    ).then(
      () => (outcome = 'resolved'),
      (e: unknown) => (outcome = e)
    );
    await settle();
    expect(outcome).toBe('pending');

    // Restored by the back/forward cache: its readers exist again and learn the request got no answer.
    const shown = new Event('pageshow');
    Object.defineProperty(shown, 'persisted', { value: true });
    window.dispatchEvent(shown);
    await settle();
    expect(outcome).toBeInstanceOf(PageUnloadAbortError);
    expect(isTransportFailure(outcome)).toBe(false);
  });

  it('types a failure as transport again once the page is shown, and before it ever leaves', async () => {
    resetPageLeavingForTests();
    const failure = await conformNativeFetch(vi.fn().mockRejectedValue(new TypeError('x')))(
      'https://x/api'
    ).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TransportFailureError);
  });
});
