/**
 * THE LANDING PREVIEW IS KEPT WHILE A SEND IS HELD ON IT (review of #5616): a tile tap at
 * `localReady` clears the landing but must not take the row - and with it the holds - off the screen.
 */
import { describe, expect, it } from 'vitest';
import { landingPreviewDiscardReason } from './landingPreviewDiscard';

const base = {
  previewed: 'landing',
  loggedIn: false,
  pending: 'landing',
  heldTargets: [] as Array<string | null>,
};

describe('landingPreviewDiscardReason', () => {
  it('keeps the preview while its landing is pending', () => {
    expect(landingPreviewDiscardReason(base)).toBeNull();
  });
  it('discards it when the reader left the landing and nothing is held', () => {
    expect(landingPreviewDiscardReason({ ...base, pending: null })).toMatch(/left/);
  });
  it('KEEPS it when the reader left the landing but a send is held on it', () => {
    expect(
      landingPreviewDiscardReason({ ...base, pending: null, heldTargets: ['landing'] })
    ).toBeNull();
  });
  it('discards it when the holds target another conversation', () => {
    expect(
      landingPreviewDiscardReason({ ...base, pending: null, heldTargets: ['other', null] })
    ).toMatch(/left/);
  });
  it('still discards it when another landing replaced it, holds or not', () => {
    expect(
      landingPreviewDiscardReason({ ...base, pending: 'other-target', heldTargets: ['landing'] })
    ).toMatch(/another landing/);
  });
  it('never discards with the session up, or with no preview', () => {
    expect(landingPreviewDiscardReason({ ...base, pending: null, loggedIn: true })).toBeNull();
    expect(landingPreviewDiscardReason({ ...base, previewed: null, pending: null })).toBeNull();
  });
});
