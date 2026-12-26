// @vitest-environment happy-dom
/**
 * The editor's hint span takes the ONE field-hint token (`text-text-placeholder`, 80% of muted,
 * 3:1 in both themes), never its own faded percentage: it is a div, not a `::placeholder`, so only
 * a class can keep it level with the other fields (`mutedTextOpacity.test.ts` refuses a fade).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MentionComposerInput from './MentionComposerInput.svelte';

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) void unmount(app);
  app = null;
  document.body.innerHTML = '';
});

describe('MentionComposerInput placeholder', () => {
  it('uses the shared placeholder token and no faded muted class', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    app = mount(MentionComposerInput, {
      target,
      props: { value: '', placeholder: 'Ecrire', onchange: () => {} },
    });
    flushSync();
    const hint = target.querySelector('.mention-composer-placeholder') as HTMLElement;
    expect(hint.textContent?.trim()).toBe('Ecrire');
    expect(hint.classList.contains('text-text-placeholder')).toBe(true);
    expect(hint.className).not.toMatch(/text-text-muted\/\d+/);
  });
});
