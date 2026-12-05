import { describe, expect, it, vi } from 'vitest';
import {
  CAP_FIRST_MS,
  CAP_MAX_MS,
  RelayRefusalGate,
  UNAVAILABLE_FIRST_MS,
  UNAVAILABLE_MAX_MS,
  refusalBackoffMs,
} from './relayRefusalGate';
import { MailTransportError } from './transport';

/**
 * The relay's refusals (lot 1's typed close codes 4005 / 4006 / 4007) never drive an open at once:
 * not eligible is never reopened, a cap backs off and counts, unavailable (our fault) backs off.
 */
const refused = (refusal: 'not_eligible' | 'cap' | 'unavailable') =>
  new MailTransportError('refused', 'closed', refusal);

describe('refusalBackoffMs', () => {
  it('doubles a cap from 60 s to 10 min, unavailable from 5 s to 5 min, and never reopens not eligible', () => {
    expect([1, 2, 3].map((n) => refusalBackoffMs('cap', n))).toEqual([
      CAP_FIRST_MS,
      2 * CAP_FIRST_MS,
      4 * CAP_FIRST_MS,
    ]);
    expect(refusalBackoffMs('cap', 50)).toBe(CAP_MAX_MS);
    expect(refusalBackoffMs('unavailable', 1)).toBe(UNAVAILABLE_FIRST_MS);
    expect(refusalBackoffMs('unavailable', 50)).toBe(UNAVAILABLE_MAX_MS);
    expect(refusalBackoffMs('not_eligible', 1)).toBe(Infinity);
  });
});

describe('RelayRefusalGate', () => {
  it('holds after a cap, counts the refusals in a row, and lets an open go once it passes', () => {
    let now = 0;
    const gate = new RelayRefusalGate(() => now);
    expect(gate.check()).toBeNull();
    expect(gate.record(refused('cap'))).toBe(true);
    expect(gate.check()).toMatchObject({ kind: 'refused', refusal: 'cap' });
    now = CAP_FIRST_MS;
    expect(gate.check()).toBeNull();
    gate.record(refused('cap'));
    now += CAP_FIRST_MS;
    expect(gate.check()).not.toBeNull();
    now += CAP_FIRST_MS;
    expect(gate.check()).toBeNull();
    gate.opened();
    gate.record(refused('cap'));
    now += CAP_FIRST_MS;
    expect(gate.check()).toBeNull();
  });

  it('never lets an open go after not eligible', () => {
    let now = 0;
    const gate = new RelayRefusalGate(() => now);
    gate.record(refused('not_eligible'));
    now = Number.MAX_SAFE_INTEGER;
    expect(gate.check()).toMatchObject({ refusal: 'not_eligible' });
  });

  it('records only relay refusals', () => {
    const gate = new RelayRefusalGate(() => 0);
    expect(gate.record(new MailTransportError('unreachable', 'down'))).toBe(false);
    expect(gate.record(new Error('x'))).toBe(false);
    expect(gate.check()).toBeNull();
  });

  it('says unavailable at error level: it is our fault', async () => {
    const { Log } = await import('$lib/utils/Log');
    const spy = vi.spyOn(Log, 'w');
    new RelayRefusalGate(() => 0).record(refused('unavailable'));
    expect(
      spy.mock.calls.some(
        ([, line]) => String(line).startsWith('ERROR:') && String(line).includes('our fault')
      )
    ).toBe(true);
    spy.mockRestore();
  });
});
