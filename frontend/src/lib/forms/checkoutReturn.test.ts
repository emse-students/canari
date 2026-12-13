import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playAppSound } from '$lib/utils/appSound';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import {
  createPaymentReader,
  isConfirmUnreadableHere,
  paymentReturnSubmissionId,
  readPaymentReturnOnce,
  watchReturnsToApp,
} from './checkoutReturn';
import type { PaymentRequestState } from './paymentReturn';

type Answer = { paymentStatus: string; requestState?: PaymentRequestState };

/** A fake screen-transition source: the test fires the edges `onAppScreenChange` would. */
function screen() {
  let listener: ((onScreen: boolean) => void) | null = null;
  const off = vi.fn(() => (listener = null));
  return {
    subscribe: (cb: (onScreen: boolean) => void) => {
      listener = cb;
      return off;
    },
    edge: (onScreen: boolean) => listener?.(onScreen),
    off,
  };
}

const epoch = vi.hoisted(() => ({ value: 0 }));
vi.mock('$lib/utils/appSound', () => ({ playAppSound: vi.fn() }));
vi.mock('$lib/utils/paymentPage', () => ({
  currentPayerPageEpoch: () => epoch.value,
  onPaymentPageEnded: () => () => {},
}));
beforeEach(() => {
  vi.mocked(playAppSound).mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe('readPaymentReturnOnce', () => {
  it.each([
    [{ paymentStatus: 'paid' }, 'confirmed'],
    [{ paymentStatus: 'pending' }, 'pending'],
    [{ paymentStatus: 'expired' }, 'pending'],
    [{ paymentStatus: 'paid_over_capacity' }, 'overCapacity'],
    [{ paymentStatus: 'cancelled', requestState: 'declined' as const }, 'declined'],
    [{ paymentStatus: 'cancelled', requestState: 'cancelled-or-expired' as const }, 'ended'],
    [{ paymentStatus: 'cancelled' }, 'error'],
  ])('reads %o once as %s', async (answer: Answer, outcome) => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const read = vi.fn(async () => answer);
    await expect(readPaymentReturnOnce(read)).resolves.toBe(outcome);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads the server limit on asking Lydia (429) as pending, not as a failure', async () => {
    const read = vi.fn(async (): Promise<Answer> => {
      throw new ApiRefusalError(429, null, 'throttled');
    });
    await expect(readPaymentReturnOnce(read)).resolves.toBe('pending');
  });

  it('throws any other failure: a failed read decides nothing', async () => {
    const read = vi.fn(async (): Promise<Answer> => {
      throw new ApiRefusalError(500, null, 'boom');
    });
    await expect(readPaymentReturnOnce(read)).rejects.toBeInstanceOf(ApiRefusalError);
  });
});

describe('createPaymentReader', () => {
  it('reads once at a time: a second ask while one is in flight answers null, asks nothing', async () => {
    let answer!: (a: Answer) => void;
    const read = vi.fn(() => new Promise<Answer>((done) => (answer = done)));
    const reader = createPaymentReader(read);
    const first = reader.readOnce();
    await expect(reader.readOnce()).resolves.toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    answer({ paymentStatus: 'paid' });
    await expect(first).resolves.toBe('confirmed');
    // Free again once the read has answered.
    read.mockResolvedValueOnce({ paymentStatus: 'pending' });
    await expect(reader.readOnce()).resolves.toBe('pending');
  });

  it('frees itself after a failed read, which it throws', async () => {
    const read = vi
      .fn<() => Promise<Answer>>()
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce({ paymentStatus: 'paid' });
    const reader = createPaymentReader(read);
    await expect(reader.readOnce()).rejects.toBeInstanceOf(TypeError);
    await expect(reader.readOnce()).resolves.toBe('confirmed');
  });
});

describe('the payment sound of a reader (one payment, one sound)', () => {
  it('a shared read never sounds by itself', async () => {
    await readPaymentReturnOnce(async () => ({ paymentStatus: 'paid' }));
    expect(playAppSound).not.toHaveBeenCalled();
  });
  it('a checkout found already paid on its first read stays silent', async () => {
    const reader = createPaymentReader(async () => ({ paymentStatus: 'paid' }));
    await reader.readOnce();
    expect(playAppSound).not.toHaveBeenCalled();
  });
  it('a checkout read pending then paid sounds exactly once', async () => {
    const read = vi
      .fn<() => Promise<Answer>>()
      .mockResolvedValueOnce({ paymentStatus: 'pending' })
      .mockResolvedValue({ paymentStatus: 'paid' });
    const reader = createPaymentReader(read);
    await reader.readOnce();
    await reader.readOnce();
    await reader.readOnce();
    expect(playAppSound).toHaveBeenCalledTimes(1);
    expect(playAppSound).toHaveBeenCalledWith('payment');
  });
  it('a checkout started on this page sounds on its first paid read', async () => {
    const reader = createPaymentReader(async () => ({ paymentStatus: 'paid' }), true);
    await reader.readOnce();
    expect(playAppSound).toHaveBeenCalledTimes(1);
  });
});

describe('watchReturnsToApp', () => {
  it('calls back on each return to the screen, never on leaving it, until unsubscribed', () => {
    const s = screen();
    const onReturn = vi.fn();
    const stop = watchReturnsToApp(onReturn, s.subscribe);
    s.edge(false);
    expect(onReturn).not.toHaveBeenCalled();
    s.edge(true);
    s.edge(false);
    s.edge(true);
    expect(onReturn).toHaveBeenCalledTimes(2);
    stop();
    expect(s.off).toHaveBeenCalledTimes(1);
    s.edge(true);
    expect(onReturn).toHaveBeenCalledTimes(2);
  });

  it('also calls back when the in-app payer page closes, and unsubscribes both sources', () => {
    const s = screen();
    let ended: () => void = () => {};
    const offEnded = vi.fn();
    const onReturn = vi.fn();
    const stop = watchReturnsToApp(onReturn, s.subscribe, (cb) => {
      ended = cb;
      return offEnded;
    });
    ended();
    expect(onReturn).toHaveBeenCalledTimes(1);
    stop();
    expect(s.off).toHaveBeenCalledTimes(1);
    expect(offEnded).toHaveBeenCalledTimes(1);
  });
});

describe('watchReturnsToApp reads once per return', () => {
  it('the foreground edge and the sheet ending of ONE return read once', () => {
    const s = screen();
    let ended: () => void = () => {};
    const onReturn = vi.fn();
    watchReturnsToApp(onReturn, s.subscribe, (cb) => {
      ended = cb;
      return () => {};
    });
    s.edge(true);
    ended();
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('the app leaving the screen again makes the next return a new one', () => {
    const s = screen();
    const onReturn = vi.fn();
    watchReturnsToApp(onReturn, s.subscribe, () => () => {});
    s.edge(true);
    s.edge(false);
    s.edge(true);
    expect(onReturn).toHaveBeenCalledTimes(2);
  });
});

/** TWO PENDING PAYMENTS (two watchers) EACH READ ONCE PER RETURN: no shared claim starves the second. */
describe('watchReturnsToApp keeps its memory per watcher', () => {
  /** A source both watchers subscribe to, as the app's one screen-transition source is. */
  function sharedSources() {
    const screens = new Set<(onScreen: boolean) => void>();
    const ends = new Set<() => void>();
    return {
      subscribe: (cb: (onScreen: boolean) => void) => {
        screens.add(cb);
        return () => screens.delete(cb);
      },
      subscribeEnded: (cb: () => void) => {
        ends.add(cb);
        return () => ends.delete(cb);
      },
      edge: (onScreen: boolean) => [...screens].forEach((cb) => cb(onScreen)),
      end: () => [...ends].forEach((cb) => cb()),
    };
  }

  it('two watchers both read once when one return raises the edge and the end', () => {
    const src = sharedSources();
    const first = vi.fn();
    const second = vi.fn();
    watchReturnsToApp(first, src.subscribe, src.subscribeEnded);
    watchReturnsToApp(second, src.subscribe, src.subscribeEnded);
    src.edge(true);
    src.end();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('a watcher mounted later still reads the return the first one already read', () => {
    const src = sharedSources();
    const first = vi.fn();
    const late = vi.fn();
    watchReturnsToApp(first, src.subscribe, src.subscribeEnded);
    src.end();
    watchReturnsToApp(late, src.subscribe, src.subscribeEnded);
    src.end();
    expect(first).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('a payer page opened since the last read makes the next end a new return (iOS: no edge between)', () => {
    const src = sharedSources();
    const onReturn = vi.fn();
    watchReturnsToApp(onReturn, src.subscribe, src.subscribeEnded);
    src.end();
    src.end();
    expect(onReturn).toHaveBeenCalledTimes(1);
    epoch.value += 1;
    src.end();
    expect(onReturn).toHaveBeenCalledTimes(2);
  });
});

describe('paymentReturnSubmissionId', () => {
  it.each([
    ['/forms/success?submission_id=s1', 's1'],
    ['/forms/success/?submission_id=s1&transaction=AB', 's1'],
    ['/forms/success', null],
    ['/forms/successor?submission_id=s1', null],
    ['/forms/f1', null],
    ['', null],
  ])('reads %s as %s', (returnTo, id) => {
    expect(paymentReturnSubmissionId(returnTo)).toBe(id);
  });
});

describe('isConfirmUnreadableHere', () => {
  it.each([
    [401, true],
    [403, true],
    [404, false],
    [429, false],
  ])('status %i -> %s', (status, unreadable) => {
    expect(isConfirmUnreadableHere(new ApiRefusalError(status, null, 'x'))).toBe(unreadable);
  });

  it('a transport failure is not a refusal', () => {
    expect(isConfirmUnreadableHere(new TypeError('network'))).toBe(false);
  });
});
