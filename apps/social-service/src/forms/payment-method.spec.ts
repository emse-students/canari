import { paymentMethodOf, type PaymentMethodRow } from './payment-method';

/** Rows in the shape the database really holds (online: method NULL, the request ids set). */
const row = (over: Partial<PaymentMethodRow>): PaymentMethodRow => ({
  paymentMethod: null,
  paymentStatus: 'free',
  totalPaid: 0,
  paymentRequestId: null,
  stripeSessionId: null,
  ...over,
});

describe('paymentMethodOf', () => {
  it('reads an online payment from its request, although the method column is NULL', () => {
    expect(
      paymentMethodOf(row({ paymentStatus: 'paid', totalPaid: 1500, paymentRequestId: 'r1' }))
    ).toBe('online');
    expect(
      paymentMethodOf(
        row({ paymentStatus: 'paid_over_capacity', totalPaid: 1500, stripeSessionId: 'u1' })
      )
    ).toBe('online');
  });

  it('says nothing where no money landed, whatever request or method the row still names', () => {
    for (const paymentStatus of [
      'pending',
      'payment_due',
      'cancelled',
      'expired',
      'pending_cash',
    ]) {
      expect(
        paymentMethodOf(row({ paymentStatus, totalPaid: 1500, paymentRequestId: 'r1' }))
      ).toBeNull();
      expect(
        paymentMethodOf(row({ paymentStatus, totalPaid: 800, paymentMethod: 'cash' }))
      ).toBeNull();
    }
  });

  it('reads money landed with no request recorded as online', () => {
    expect(paymentMethodOf(row({ paymentStatus: 'paid', totalPaid: 500 }))).toBe('online');
    expect(paymentMethodOf(row({ paymentStatus: 'refunded', totalPaid: 500 }))).toBe('online');
  });

  it('reads cash from the one value the column ever holds', () => {
    // A cash answer paid in person is cash.
    expect(
      paymentMethodOf(row({ paymentMethod: 'cash', paymentStatus: 'paid', totalPaid: 800 }))
    ).toBe('cash');
  });

  it('says nothing for a free or fully discounted answer, and for one that reached no payment', () => {
    expect(paymentMethodOf(row({}))).toBeNull();
    // Free even if an old request id lingers (a price lowered to 0 afterwards): nothing was paid.
    expect(paymentMethodOf(row({ paymentStatus: 'free', paymentRequestId: 'r1' }))).toBeNull();
    expect(paymentMethodOf(row({ paymentStatus: 'waiting', totalPaid: 900 }))).toBeNull();
    expect(paymentMethodOf(row({ paymentStatus: 'payment_due', totalPaid: 900 }))).toBeNull();
  });
});
