import { describe, expect, it } from 'vitest';
import { groupSlices, isPartlyValidated, type EventSliceLine } from './eventSlices';

const line = (verdict: EventSliceLine['verdict'], name: string | null = 'BDE'): EventSliceLine => ({
  governorId: name,
  governorName: name,
  verdict,
  reason: verdict === 'rejected' ? 'no' : null,
});

describe('groupSlices', () => {
  it('groups by verdict and keeps the order of arrival', () => {
    const g = groupSlices([line('pending', 'A'), line('validated', 'B'), line('pending', 'C')]);
    expect(g.pending.map((s) => s.governorName)).toEqual(['A', 'C']);
    expect(g.validated).toHaveLength(1);
    expect(g.rejected).toHaveLength(0);
  });
  it('answers empty groups for a server that sends no slices', () => {
    expect(groupSlices(undefined)).toEqual({ validated: [], pending: [], rejected: [] });
  });
});

describe('isPartlyValidated', () => {
  it('is true for a validated event with a pending or refused slice', () => {
    expect(
      isPartlyValidated({ status: 'validated', slices: [line('validated'), line('pending')] })
    ).toBe(true);
    expect(
      isPartlyValidated({ status: 'validated', slices: [line('validated'), line('rejected')] })
    ).toBe(true);
  });
  it('is false when every slice validated, or the summary is not validated', () => {
    expect(isPartlyValidated({ status: 'validated', slices: [line('validated')] })).toBe(false);
    expect(
      isPartlyValidated({ status: 'pending', slices: [line('validated'), line('pending')] })
    ).toBe(false);
    expect(isPartlyValidated({ status: 'validated' })).toBe(false);
    // No slice validated: nothing is published, so it is not "partly" published.
    expect(
      isPartlyValidated({ status: 'validated', slices: [line('pending'), line('rejected')] })
    ).toBe(false);
  });
});
