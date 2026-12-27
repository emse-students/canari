import { describe, expect, it } from 'vitest';
import { GridApiError, gridErrorMessage, pushReasonLabel } from './campusGridAdmin';

describe('campusGridAdmin refusals', () => {
  it('every push reason has its own words, "invalid" included (core refused the document)', () => {
    const reasons = ['not_configured', 'refused', 'invalid', 'upstream', 'unreachable'];
    const labels = reasons.map((r) => pushReasonLabel(r));
    expect(new Set(labels).size).toBe(reasons.length);
    // An unknown reason falls to the generic upstream wording, never to "invalid".
    expect(pushReasonLabel('something-new')).toBe(pushReasonLabel('upstream'));
  });

  it('a full grid says so (GRID_LIMIT_REACHED), not the generic failure', () => {
    const full = gridErrorMessage(new GridApiError(409, 'GRID_LIMIT_REACHED'));
    expect(full).not.toBe(gridErrorMessage(new GridApiError(500, null)));
    expect(full).toContain('12');
  });
});
