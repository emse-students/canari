import { describe, expect, it, vi } from 'vitest';
import { ACTIONS_MARGIN_REM, TEXT_MARGIN_REM, landscapeZones } from './landscapeLayout';

vi.spyOn(console, 'debug').mockImplementation(() => {});

describe('landscapeZones', () => {
  it('puts nothing in a picture that fills the width', () => {
    expect(landscapeZones(0)).toEqual({ textInMargin: false, actionsInMargin: false });
  });

  it('puts the actions in a margin of 7rem and the text only from 14rem', () => {
    expect(landscapeZones(ACTIONS_MARGIN_REM * 16)).toEqual({
      textInMargin: false,
      actionsInMargin: true,
    });
    expect(landscapeZones(ACTIONS_MARGIN_REM * 16 - 1).actionsInMargin).toBe(false);
    expect(landscapeZones(TEXT_MARGIN_REM * 16).textInMargin).toBe(true);
    expect(landscapeZones(TEXT_MARGIN_REM * 16 - 1).textInMargin).toBe(false);
  });
});
