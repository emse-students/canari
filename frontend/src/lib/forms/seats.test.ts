import { describe, it, expect } from 'vitest';
import {
  depositConfigPayload,
  earlyBirdPercentNow,
  partyPayload,
  partyReady,
  partyTotal,
  resizeParty,
  seatsAllowed,
  seatsConfigPayload,
  SOLO,
} from './seats';

describe('the price of a party', () => {
  // The SAME table as the server's `seats-and-early-bird.spec.ts` (`applyAnswerFactors`).
  it.each([
    [1000, 1, null, 1000],
    [1000, 3, null, 3000],
    [1000, 1, 20, 800],
    [1000, 3, 20, 2400],
    [999, 1, 10, 899],
  ])('%i cents, %i seat(s), early-bird %s -> %i', (cents, seats, percent, expected) => {
    expect(partyTotal(cents, seats, percent)).toBe(expected);
  });
});

describe('the early-bird shown now', () => {
  const form = { earlyBirdPercent: 20, earlyBirdEndsAt: '2026-12-31T00:00:00.000Z' };
  it('shows the percent until the instant, and none after', () => {
    expect(earlyBirdPercentNow(form, Date.parse('2026-12-30T00:00:00Z'))).toBe(20);
    expect(earlyBirdPercentNow(form, Date.parse('2027-01-01T00:00:00Z'))).toBeNull();
    expect(earlyBirdPercentNow({}, 0)).toBeNull();
  });
});

describe('the party', () => {
  it('a form with no setting allows one seat, and the bound holds', () => {
    expect(seatsAllowed({})).toBe(1);
    expect(seatsAllowed({ maxSeatsPerAnswer: 4 })).toBe(4);
    expect(seatsAllowed({ maxSeatsPerAnswer: 99 })).toBe(10);
  });

  it('resizes keeping the names typed, clamped to the maximum', () => {
    const three = resizeParty({ seats: 1, names: [] }, 3, 4);
    expect(three).toEqual({ seats: 3, names: ['', ''] });
    const named = { seats: 3, names: ['Ada', 'Bob'] };
    expect(resizeParty(named, 2, 4)).toEqual({ seats: 2, names: ['Ada'] });
    expect(resizeParty(named, 9, 4)).toEqual({ seats: 4, names: ['Ada', 'Bob', ''] });
    expect(resizeParty(named, 0, 4)).toEqual(SOLO);
  });

  it('is ready only when every guest is named', () => {
    expect(partyReady(SOLO)).toBe(true);
    expect(partyReady({ seats: 2, names: [' '] })).toBe(false);
    expect(partyReady({ seats: 2, names: ['Ada'] })).toBe(true);
    expect(partyReady({ seats: 2, names: ['x'.repeat(81)] })).toBe(false);
  });

  it('sends nothing for one seat, and trimmed names beyond', () => {
    expect(partyPayload(SOLO)).toEqual({});
    expect(partyPayload({ seats: 2, names: [' Ada '] })).toEqual({ seats: 2, seatNames: ['Ada'] });
  });
});

describe('the editor payload', () => {
  const paid = { anonymous: false, requiresPayment: true };
  it('keeps both halves of an early-bird or neither, and one seat on an anonymous form', () => {
    expect(
      seatsConfigPayload(
        { maxSeatsPerAnswer: 3, earlyBirdPercent: 25, earlyBirdEndsAt: '2026-12-31T12:00' },
        paid
      )
    ).toMatchObject({ maxSeatsPerAnswer: 3, earlyBirdPercent: 25 });
    expect(
      seatsConfigPayload({ maxSeatsPerAnswer: 3, earlyBirdPercent: 25, earlyBirdEndsAt: '' }, paid)
    ).toMatchObject({ earlyBirdPercent: null, earlyBirdEndsAt: null });
    expect(
      seatsConfigPayload(
        { maxSeatsPerAnswer: 3, earlyBirdPercent: 25, earlyBirdEndsAt: '2026-12-31T12:00' },
        { anonymous: true, requiresPayment: false }
      )
    ).toEqual({ maxSeatsPerAnswer: 1, earlyBirdPercent: null, earlyBirdEndsAt: null });
  });
});

describe('the payment in two times of a form save', () => {
  const ok = {
    anonymous: false,
    requiresPayment: true,
    isPublic: false,
    allowCashPayment: false,
    allowOnlinePayment: true,
    grantsCotisation: false,
    hasAssociation: true,
  };
  const state = { depositEuros: 30, balanceDueAt: '2026-06-01T10:00' };

  it('sends the deposit in cents and the date as an ISO instant', () => {
    const out = depositConfigPayload(state, ok);
    expect(out.depositCents).toBe(3000);
    expect(out.balanceDueAt).toBe(new Date('2026-06-01T10:00').toISOString());
  });

  it.each([
    ['anonymous', { anonymous: true }],
    ['public', { isPublic: true }],
    ['cash allowed', { allowCashPayment: true }],
    ['online off', { allowOnlinePayment: false }],
    ['cotisation', { grantsCotisation: true }],
    ['no association', { hasAssociation: false }],
    ['free', { requiresPayment: false }],
  ])('clears the plan on a form that is %s', (_name, patch) => {
    expect(depositConfigPayload(state, { ...ok, ...patch })).toEqual({
      depositCents: null,
      balanceDueAt: null,
    });
  });

  it('clears a half-set plan and a deposit under the provider minimum', () => {
    const none = { depositCents: null, balanceDueAt: null };
    expect(depositConfigPayload({ depositEuros: 30, balanceDueAt: '' }, ok)).toEqual(none);
    expect(
      depositConfigPayload({ depositEuros: undefined, balanceDueAt: state.balanceDueAt }, ok)
    ).toEqual(none);
    expect(
      depositConfigPayload({ depositEuros: 0.4, balanceDueAt: state.balanceDueAt }, ok)
    ).toEqual(none);
  });
});
