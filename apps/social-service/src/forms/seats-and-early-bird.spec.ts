import { BadRequestException } from '@nestjs/common';
import {
  applyAnswerFactors,
  assertSeatsAndEarlyBirdConfig,
  earlyBirdAppliedPercent,
  parseSeatsRequest,
  seatsFit,
} from './seats-and-early-bird';

describe('seats per answer', () => {
  it('an absent request is one seat, exactly the old form', () => {
    expect(parseSeatsRequest({ maxSeatsPerAnswer: 1 }, {})).toEqual({ seats: 1, seatNames: null });
    expect(parseSeatsRequest({}, { seats: 1 })).toEqual({ seats: 1, seatNames: null });
  });

  it('takes the guests names, trimmed, one per extra seat', () => {
    expect(
      parseSeatsRequest({ maxSeatsPerAnswer: 3 }, { seats: 3, seatNames: [' Ada ', 'Bob'] })
    ).toEqual({ seats: 3, seatNames: ['Ada', 'Bob'] });
  });

  it.each([
    [{ seats: 2 }, 'a missing name'],
    [{ seats: 2, seatNames: ['  '] }, 'an empty name'],
    [{ seats: 2, seatNames: ['a', 'b'] }, 'too many names'],
    [{ seats: 4, seatNames: ['a', 'b', 'c'] }, 'more seats than the form allows'],
    [{ seats: 0 }, 'zero seats'],
    [{ seats: 1.5 }, 'a fraction'],
    [{ seats: '2', seatNames: ['a'] }, 'a string'],
    [{ seats: 2, seatNames: ['x'.repeat(81)] }, 'a name past the bound'],
  ])('refuses %j (%s)', (input, _why) => {
    expect(() => parseSeatsRequest({ maxSeatsPerAnswer: 3 }, input as any)).toThrow(
      BadRequestException
    );
  });

  it('refuses names sent for a single seat, and seats on a one-seat form', () => {
    expect(() =>
      parseSeatsRequest({ maxSeatsPerAnswer: 3 }, { seats: 1, seatNames: ['a'] })
    ).toThrow(BadRequestException);
    expect(() =>
      parseSeatsRequest({ maxSeatsPerAnswer: 1 }, { seats: 2, seatNames: ['a'] })
    ).toThrow(BadRequestException);
  });

  it('capacity is a sum: seats fit only while taken + seats <= max', () => {
    expect(seatsFit(9, 1, 10)).toBe(true);
    expect(seatsFit(9, 2, 10)).toBe(false);
    expect(seatsFit(10, 1, 10)).toBe(false);
    // One seat is exactly the old `taken < max`.
    for (let taken = 0; taken < 12; taken++) expect(seatsFit(taken, 1, 10)).toBe(taken < 10);
  });
});

describe('the early-bird price', () => {
  it('applies only before the instant, from the clock the caller asked', () => {
    const form = { earlyBirdPercent: 20, earlyBirdEndsAt: new Date() };
    expect(earlyBirdAppliedPercent(form, true)).toBe(20);
    expect(earlyBirdAppliedPercent(form, false)).toBeNull();
    expect(
      earlyBirdAppliedPercent({ earlyBirdPercent: null, earlyBirdEndsAt: null }, true)
    ).toBeNull();
  });

  it('discounts the total then multiplies by the seats, rounding to the cent', () => {
    expect(applyAnswerFactors(1000, { seats: 1, earlyBirdPercent: null })).toBe(1000);
    expect(applyAnswerFactors(1000, { seats: 3, earlyBirdPercent: null })).toBe(3000);
    expect(applyAnswerFactors(1000, { seats: 1, earlyBirdPercent: 20 })).toBe(800);
    expect(applyAnswerFactors(1000, { seats: 3, earlyBirdPercent: 20 })).toBe(2400);
    expect(applyAnswerFactors(999, { seats: 1, earlyBirdPercent: 10 })).toBe(899);
  });

  it('a resume with the STORED factors charges what the send charged', () => {
    const sent = applyAnswerFactors(1250, { seats: 2, earlyBirdPercent: 15 });
    expect(applyAnswerFactors(1250, { seats: 2, earlyBirdPercent: 15 })).toBe(sent);
  });
});

describe('the form configuration', () => {
  it('accepts the defaults and a coherent form', () => {
    expect(() => assertSeatsAndEarlyBirdConfig({})).not.toThrow();
    expect(() =>
      assertSeatsAndEarlyBirdConfig({
        maxSeatsPerAnswer: 4,
        requiresPayment: true,
        earlyBirdPercent: 25,
        earlyBirdEndsAt: new Date(),
      })
    ).not.toThrow();
  });

  it.each([
    [{ maxSeatsPerAnswer: 2, anonymous: true }],
    [{ maxSeatsPerAnswer: 11 }],
    [{ maxSeatsPerAnswer: 0 }],
    [{ earlyBirdPercent: 10, requiresPayment: true }],
    [{ earlyBirdEndsAt: new Date(), requiresPayment: true }],
    [{ earlyBirdPercent: 95, earlyBirdEndsAt: new Date(), requiresPayment: true }],
    [{ earlyBirdPercent: 10, earlyBirdEndsAt: new Date(), requiresPayment: false }],
  ])('refuses %j', (form) => {
    expect(() => assertSeatsAndEarlyBirdConfig(form as any)).toThrow(BadRequestException);
  });
});

describe('a party can never exceed the whole capacity', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `Guest ${i + 1}`);

  it('refuses seats above the capacity at submit, whatever the form allows', () => {
    const form = { maxSeatsPerAnswer: 10, maxSubmissions: 4 };
    expect(() => parseSeatsRequest(form, { seats: 6, seatNames: names(5) })).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ code: 'FORM_SEATS_INVALID' }) })
    );
    expect(parseSeatsRequest(form, { seats: 4, seatNames: names(3) }).seats).toBe(4);
  });

  it('puts no bound on a form without capacity', () => {
    expect(
      parseSeatsRequest(
        { maxSeatsPerAnswer: 10, maxSubmissions: null },
        { seats: 10, seatNames: names(9) }
      ).seats
    ).toBe(10);
  });

  it('refuses a capacity under the seats one answer may take, at the form save', () => {
    expect(() =>
      assertSeatsAndEarlyBirdConfig({ maxSeatsPerAnswer: 6, maxSubmissions: 4 })
    ).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ code: 'FORM_SEATS_CONFIG' }) })
    );
    expect(() =>
      assertSeatsAndEarlyBirdConfig({ maxSeatsPerAnswer: 4, maxSubmissions: 4 })
    ).not.toThrow();
    expect(() =>
      assertSeatsAndEarlyBirdConfig({ maxSeatsPerAnswer: 6, maxSubmissions: 0 })
    ).not.toThrow();
  });
});
