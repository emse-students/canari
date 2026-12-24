import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { SocialApiError } from './api';
import { adminElevationMessage } from './adminElevationRefusal';

describe('adminElevationMessage', () => {
  it('says "seat yourself" for the elevation code', () => {
    const err = new SocialApiError('prose', 'PLATFORM_ADMIN_ELEVATION_REQUIRED', 403);
    expect(adminElevationMessage(err)).toBe(m.asso_admin_elevation_required());
  });
  it('gives a flag the kind excludes its own sentence, never the elevation one', () => {
    const err = new SocialApiError('prose', 'PLATFORM_ADMIN_FLAG_NOT_APPLICABLE', 403);
    expect(adminElevationMessage(err)).toBe(m.asso_admin_flag_not_applicable());
    expect(adminElevationMessage(err)).not.toBe(m.asso_admin_elevation_required());
  });
  it('leaves every other refusal to the caller', () => {
    expect(adminElevationMessage(new SocialApiError('x', 'WHATEVER', 403))).toBeNull();
    expect(adminElevationMessage(new Error('x'))).toBeNull();
  });
});
