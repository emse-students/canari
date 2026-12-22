import { describe, expect, it } from 'vitest';
import { CARD_GAP, CARD_WIDTH, placeHoverCard } from './hoverCardPlacement';

const viewport = { width: 1200, height: 800 };

describe('placeHoverCard', () => {
  it('sits right of the lesson, top-aligned, when both fit', () => {
    const p = placeHoverCard({ top: 100, left: 200, right: 300 }, 250, viewport);
    expect(p).toEqual({ left: 300 + CARD_GAP, top: 100, maxHeight: 800 - 2 * CARD_GAP });
  });

  it('flips to the left when the right lacks room', () => {
    const p = placeHoverCard({ top: 100, left: 1000, right: 1100 }, 250, viewport);
    expect(p.left).toBe(1000 - CARD_GAP - CARD_WIDTH);
  });

  it('lifts a card whose bottom would pass the window edge, so all of it is reachable', () => {
    // The owner's case: a lesson near the bottom and a tall pinned card (note, description).
    const p = placeHoverCard({ top: 700, left: 200, right: 300 }, 400, viewport);
    expect(p.top).toBe(800 - CARD_GAP - 400);
    expect(p.top + 400).toBeLessThanOrEqual(800 - CARD_GAP);
  });

  it('caps a card taller than the viewport at the top gap; it scrolls inside', () => {
    const p = placeHoverCard({ top: 500, left: 200, right: 300 }, 2000, viewport);
    expect(p.top).toBe(CARD_GAP);
    expect(p.maxHeight).toBe(800 - 2 * CARD_GAP);
  });

  it('never rises above the top gap for a lesson scrolled partly out above', () => {
    const p = placeHoverCard({ top: -50, left: 200, right: 300 }, 200, viewport);
    expect(p.top).toBe(CARD_GAP);
  });

  it('an unmeasured card (height 0) starts at the lesson top', () => {
    expect(placeHoverCard({ top: 700, left: 200, right: 300 }, 0, viewport).top).toBe(700);
  });
});
