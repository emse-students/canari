import { BadRequestException } from '@nestjs/common';
import {
  amountDueNow,
  assertDepositConfig,
  balanceAskable,
  balanceOf,
  depositFor,
  paidSoFar,
  phaseOf,
  statusForLandedPayment,
  type InstalmentRow,
} from './form-instalments';

const NOW = new Date('2026-12-26T10:00:00Z');

const row = (over: Partial<InstalmentRow> = {}): InstalmentRow => ({
  totalPaid: 10000,
  depositCents: 3000,
  depositPaidAt: null,
  balanceRequestedAt: null,
  balancePaidAt: null,
  ...over,
});

const config = {
  requiresPayment: true,
  associationId: 'asso1',
  depositCents: 3000,
  balanceDueAt: '2027-02-01T00:00:00Z',
};

describe('depositFor', () => {
  it('is the deposit per seat, times the seats', () => {
    expect(depositFor({ depositCents: 3000 }, 20000, 1)).toBe(3000);
    expect(depositFor({ depositCents: 3000 }, 20000, 3)).toBe(9000);
  });

  it('is null (one payment) with no plan on the form', () => {
    expect(depositFor({ depositCents: null }, 20000, 1)).toBeNull();
  });

  it('is capped at the total, which then leaves no balance: one payment', () => {
    expect(depositFor({ depositCents: 30000 }, 20000, 1)).toBeNull();
  });

  it('is null when the balance would fall under the provider minimum', () => {
    // 49 cents left cannot be a payment of its own.
    expect(depositFor({ depositCents: 3000 }, 3049, 1)).toBeNull();
    expect(depositFor({ depositCents: 3000 }, 3050, 1)).toBe(3000);
  });
});

describe('phaseOf and amountDueNow', () => {
  it('reads one payment for a row with no plan', () => {
    const r = row({ depositCents: null });
    expect(phaseOf(r)).toBe('none');
    expect(amountDueNow(r)).toBe(10000);
  });

  it('asks the deposit while it is unpaid', () => {
    expect(phaseOf(row())).toBe('deposit');
    expect(amountDueNow(row())).toBe(3000);
  });

  it('asks the balance once the deposit landed, whether or not its request was issued', () => {
    const landed = row({ depositPaidAt: NOW });
    expect(phaseOf(landed)).toBe('balance-not-asked');
    expect(amountDueNow(landed)).toBe(7000);
    const asked = row({ depositPaidAt: NOW, balanceRequestedAt: NOW });
    expect(phaseOf(asked)).toBe('balance-asked');
    expect(amountDueNow(asked)).toBe(7000);
  });

  it('asks nothing once both parts landed', () => {
    const done = row({ depositPaidAt: NOW, balanceRequestedAt: NOW, balancePaidAt: NOW });
    expect(phaseOf(done)).toBe('settled');
    expect(amountDueNow(done)).toBe(0);
  });

  it('keeps the two parts adding up to the total', () => {
    const r = row({ totalPaid: 12345, depositCents: 5000 });
    expect(r.depositCents! + balanceOf(r)).toBe(12345);
  });
});

describe('paidSoFar', () => {
  it('counts what landed: nothing, the deposit, then the total', () => {
    expect(paidSoFar(row())).toBe(0);
    expect(paidSoFar(row({ depositPaidAt: NOW }))).toBe(3000);
    expect(
      paidSoFar(row({ depositPaidAt: NOW, balanceRequestedAt: NOW, balancePaidAt: NOW }))
    ).toBe(10000);
    expect(paidSoFar(row({ depositCents: null }))).toBe(10000);
  });
});

describe('statusForLandedPayment', () => {
  it('gives the deposit of a plan paid_deposit, the balance and a whole payment paid', () => {
    expect(statusForLandedPayment('deposit', 'paid')).toBe('paid_deposit');
    expect(statusForLandedPayment('balance-asked', 'paid')).toBe('paid');
    expect(statusForLandedPayment('none', 'paid')).toBe('paid');
  });

  it('keeps a payment that landed with no seat paid_over_capacity, whatever the part', () => {
    expect(statusForLandedPayment('deposit', 'paid_over_capacity')).toBe('paid_over_capacity');
    expect(statusForLandedPayment('none', 'paid_over_capacity')).toBe('paid_over_capacity');
  });
});

describe('balanceAskable', () => {
  it('is true only for an answer holding its seat on a deposit with the balance unpaid', () => {
    const landed = { ...row({ depositPaidAt: NOW }), paymentStatus: 'paid_deposit' };
    expect(balanceAskable(landed)).toBe(true);
    expect(balanceAskable({ ...landed, balanceRequestedAt: NOW })).toBe(true);
    expect(balanceAskable({ ...landed, paymentStatus: 'refunded' })).toBe(false);
    expect(balanceAskable({ ...landed, paymentStatus: 'paid_over_capacity' })).toBe(false);
    expect(balanceAskable({ ...row(), paymentStatus: 'pending' })).toBe(false);
    expect(
      balanceAskable({
        ...row({ depositPaidAt: NOW, balancePaidAt: NOW }),
        paymentStatus: 'paid',
      })
    ).toBe(false);
  });
});

describe('assertDepositConfig', () => {
  it('accepts no plan and a complete one', () => {
    expect(() => assertDepositConfig({})).not.toThrow();
    expect(() => assertDepositConfig(config)).not.toThrow();
  });

  it.each([
    ['a deposit without its date', { balanceDueAt: null }],
    ['a date without its deposit', { depositCents: null }],
    ['a deposit under the provider minimum', { depositCents: 49 }],
    ['a form that charges nothing', { requiresPayment: false }],
    ['an anonymous form', { anonymous: true }],
    ['a form that grants a cotisation', { grantsCotisation: true }],
    ['a form that takes cash', { allowCashPayment: true }],
    ['a form with no online payment', { allowOnlinePayment: false }],
    ['a form of no association', { associationId: null }],
    ['a public form', { isPublic: true }],
  ])('refuses %s with the typed deposit refusal', (_why, over) => {
    let thrown: unknown;
    try {
      assertDepositConfig({ ...config, ...over });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify((thrown as BadRequestException).getResponse())).toContain(
      'FORM_DEPOSIT_CONFIG'
    );
  });
});
