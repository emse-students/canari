import { describe, expect, it } from 'vitest';
import { TEXT_MARGIN_REM, landscapeZones } from './landscapeLayout';

describe('landscapeZones', () => {
  it('puts nothing in a picture that fills the width', () => {
    expect(landscapeZones(0)).toEqual({ textInMargin: false });
  });

  it('puts the text in the margin only from 14rem', () => {
    expect(landscapeZones(TEXT_MARGIN_REM * 16).textInMargin).toBe(true);
    expect(landscapeZones(TEXT_MARGIN_REM * 16 - 1).textInMargin).toBe(false);
  });
});
