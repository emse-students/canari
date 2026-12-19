import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BACKDROP_FADE_MS,
  backdropFadeMs,
  backdropMotifsDrawn,
  backdropsActive,
} from './backdropPolicy';

describe('when the backdrops are drawn', () => {
  it('draws them when the setting is on and nothing asks for less', () => {
    expect(
      backdropsActive({ enabled: true, reducedMotion: false, reducedTransparency: false })
    ).toBe(true);
  });

  it('draws nothing when the setting is off', () => {
    expect(
      backdropsActive({ enabled: false, reducedMotion: false, reducedTransparency: false })
    ).toBe(false);
  });

  it('draws nothing under reduced motion, even with the setting on', () => {
    expect(
      backdropsActive({ enabled: true, reducedMotion: true, reducedTransparency: false })
    ).toBe(false);
  });

  it('draws nothing under reduced transparency, even with the setting on', () => {
    expect(
      backdropsActive({ enabled: true, reducedMotion: false, reducedTransparency: true })
    ).toBe(false);
  });
});

describe('the cross-fade between sections', () => {
  it('lasts 200 ms on a desktop window', () => {
    expect(BACKDROP_FADE_MS).toBe(200);
    expect(backdropFadeMs({ desktop: true, reducedMotion: false })).toBe(200);
  });

  it('does not exist on a phone or under reduced motion', () => {
    expect(backdropFadeMs({ desktop: false, reducedMotion: false })).toBe(0);
    expect(backdropFadeMs({ desktop: true, reducedMotion: true })).toBe(0);
  });
});

describe('the stylesheet repeats the two media queries as a guard', () => {
  const css = readFileSync(join(__dirname, '../../app.css'), 'utf8');
  const block = css.slice(css.indexOf('The page asked for less motion or less transparency'));

  it('hides the layer and restores the opaque surfaces under either query', () => {
    expect(block).toMatch(
      /@media \(prefers-reduced-motion: reduce\), \(prefers-reduced-transparency: reduce\) \{/
    );
    expect(block).toMatch(/\.section-backdrop \{\s*display: none;/);
    expect(block).toMatch(/--cn-surface: var\(--cn-surface-solid\);/);
    expect(block).toMatch(/--color-cn-card: var\(--cn-surface-card-solid\);/);
  });

  it('never blurs: no backdrop-filter in the backdrop rules', () => {
    const rules = css.slice(css.indexOf('DECORATED SECTION BACKDROPS'));
    expect(rules).not.toMatch(/backdrop-filter\s*:/);
    expect(rules).not.toMatch(/filter\s*:\s*blur/);
  });
});

describe('the decorative drawings', () => {
  it('are drawn on a desktop width only; a phone keeps the tint alone', () => {
    expect(backdropMotifsDrawn({ desktop: true })).toBe(true);
    expect(backdropMotifsDrawn({ desktop: false })).toBe(false);
  });
});
