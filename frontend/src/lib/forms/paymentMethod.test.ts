import { describe, expect, it } from 'vitest';
import { paidMethodOf } from './paymentMethod';

describe('paidMethodOf', () => {
  it('reads an online payment from the real stored shape: null method, money landed', () => {
    expect(paidMethodOf({ paymentStatus: 'paid', paymentMethod: null, totalPaid: 500 })).toBe(
      'online'
    );
    expect(paidMethodOf({ paymentStatus: 'paid', totalPaid: 500 })).toBe('online');
  });

  it('reads cash from the stored word', () => {
    expect(paidMethodOf({ paymentStatus: 'paid', paymentMethod: 'cash', totalPaid: 500 })).toBe(
      'cash'
    );
  });

  it('has no method for a paid row that charged nothing, or a row that is not paid', () => {
    expect(paidMethodOf({ paymentStatus: 'paid', paymentMethod: null, totalPaid: 0 })).toBeNull();
    expect(
      paidMethodOf({ paymentStatus: 'pending', paymentMethod: null, totalPaid: 500 })
    ).toBeNull();
    expect(paidMethodOf({ paymentStatus: 'free', paymentMethod: null, totalPaid: 0 })).toBeNull();
  });
});
