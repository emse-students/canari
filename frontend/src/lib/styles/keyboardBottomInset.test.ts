/**
 * THE BOTTOM INSET WHILE THE KEYBOARD IS UP IS DECIDED IN ONE RULE (owner, 2026-12-09): content ends
 * at the keyboard, with no tab bar reserve (the bar is unmounted then) - for Mail, Discussions, every
 * tab page, and /search (whose own scroller carries the inset instead).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, '../../app.css'), 'utf8').replaceAll('\r\n', '\n');
const layout = readFileSync(join(dir, '../../routes/+layout.svelte'), 'utf8').replaceAll(
  '\r\n',
  '\n'
);

function body(selector: string): string | null {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) return null;
  return css.slice(at, css.indexOf('}', at));
}

describe('the wrapper bottom while the keyboard is open', () => {
  it('reserves the keyboard inset and not the tab bar, on every ordinary page', () => {
    const rule = body(
      '.keyboard-open:not(.fullscreen-place-open) .page-scroll-wrap:not(:has(.app-layout))'
    );
    expect(rule).not.toBeNull();
    expect(rule).toContain('padding-bottom: var(--keyboard-layout-inset-bottom, 0px)');
    expect(rule).not.toContain('bottom-nav-reserve');
  });

  it('leaves the chat shell and the full-screen places to their own bottom', () => {
    expect(body('.page-scroll-wrap:has(.app-layout)')).toContain('padding-bottom: 0');
    expect(body('.fullscreen-place-open .page-scroll-wrap')).toContain('padding-bottom: 0');
  });

  it('runs on the class the layout toggles with the keyboard, the same one that unmounts the bar', () => {
    expect(layout).toContain("classList.toggle('keyboard-open', isKeyboardOpen)");
    expect(layout).toContain('!isKeyboardOpen');
  });
});
