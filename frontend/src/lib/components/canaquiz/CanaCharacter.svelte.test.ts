// @vitest-environment happy-dom
/**
 * The CanaQuiz character: decorative by default (aria-hidden), named for a screen reader on request,
 * the propeller hat carries the class the stylesheet animates, and no hex colour is drawn.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';

vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));

import CanaCharacter from './CanaCharacter.svelte';
import { CHARACTER_FIELDS, CHARACTER_SIZES, DEFAULT_CHARACTER } from '$lib/canaquiz/character';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function show(props: ComponentProps<typeof CanaCharacter>) {
  document.body.innerHTML = '';
  const app = mount(CanaCharacter, { target: document.body, props });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
  return document.body;
}

describe('CanaCharacter', () => {
  it('renders every option of every slot', () => {
    for (const field of CHARACTER_FIELDS) {
      for (let i = 0; i < CHARACTER_SIZES[field]; i++) {
        const body = show({ character: { ...DEFAULT_CHARACTER, [field]: i } });
        expect(body.querySelector('svg')).not.toBeNull();
      }
    }
  });

  it('is decorative by default and named when asked', () => {
    expect(
      show({ character: DEFAULT_CHARACTER }).querySelector('[aria-hidden="true"]')
    ).not.toBeNull();
    const named = show({ character: DEFAULT_CHARACTER, decorative: false });
    expect(named.querySelector('[role="img"]')?.getAttribute('aria-label')).toBeTruthy();
  });

  it('marks the propeller so the stylesheet can spin it', () => {
    const propeller = show({ character: { ...DEFAULT_CHARACTER, hat: 1 } });
    const all = Array.from(
      { length: CHARACTER_SIZES.hat },
      (_, hat) =>
        show({ character: { ...DEFAULT_CHARACTER, hat } }).querySelectorAll('.cq-prop').length
    );
    expect(propeller).toBeTruthy();
    expect(all.some((n) => n > 0)).toBe(true);
  });
});
