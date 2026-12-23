/**
 * THE POLLS AND PINNED BARS ARE GLASS PIECES OF THE PHONE APPS' HEADER (user, 2026-10-12): they
 * were opaque white full-width bars floating in the middle of the glass chrome. In the apps' narrow
 * layout each trigger is a centred glass pill and the list it opens a glass panel; the website keeps
 * the opaque bar. No rendering test sees a backdrop, so the gate reads the rule and the markup.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/app.css', 'utf8');
const markup = readFileSync('src/lib/components/chat/ChatArea.svelte', 'utf8');

/** The body of the LAST rule whose selector list ends with `selector` (the standalone one). */
function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const all = [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g'))];
  return all.at(-1)?.[1] ?? '';
}

/** The glass block: only the apps' narrow layout floats the chrome over the thread. */
const narrow = css.slice(css.indexOf('@media (width < 48rem)'));

describe('the polls and pinned bars in the glass chrome', () => {
  it('are glass, with the -webkit- spelling WKWebView needs', () => {
    const glass = ruleBody(
      '.chat-glass-chrome .chat-chrome-bar,\n  .chat-glass-chrome .chat-chrome-panel'
    );
    expect(glass).toContain('var(--glass-chrome-bg)');
    expect(glass).toContain('var(--glass-chrome-edge)');
    expect(glass).toMatch(/-webkit-backdrop-filter:\s*(?:var\(--glass-chrome-blur\)|blur\()/);
    expect(glass).toMatch(/[^-]backdrop-filter:\s*(?:var\(--glass-chrome-blur\)|blur\()/);
    expect(readFileSync('src/app.css', 'utf8')).toMatch(/--glass-chrome-blur:\s*blur\(/);
    expect(narrow).toContain('.chat-glass-chrome .chat-chrome-bar,');
  });

  it('draw the trigger as a centred pill and the list at the larger-card corner', () => {
    const bar = ruleBody('.chat-glass-chrome .chat-chrome-bar');
    expect(bar).toContain('width: fit-content');
    expect(bar).toContain('margin-inline: auto');
    expect(bar).toContain('border-radius: 9999px');
    expect(ruleBody('.chat-glass-chrome .chat-chrome-panel')).toContain(
      'border-radius: var(--radius-2xl)'
    );
  });

  it('let touches land on the list itself, not only on its rows', () => {
    expect(css).toMatch(
      /\.chat-glass-chrome\s+\.chat-chrome-slot\s+:is\([^)]*\.chat-chrome-panel[^)]*\)\s*\{\s*pointer-events: auto;/
    );
  });

  it('are worn by both bars and both lists in ChatArea', () => {
    expect(markup.match(/class="chat-chrome-strip /g)).toHaveLength(2);
    expect(markup.match(/class="chat-chrome-bar /g)).toHaveLength(2);
    expect(markup.match(/class="chat-chrome-panel /g)).toHaveLength(2);
  });
});

describe('the glass name pill', () => {
  const header = readFileSync('src/lib/components/chat/ChatHeader.svelte', 'utf8');

  it('hugs its content, centred, and fades only past the free width (owner, 2026-12-09)', () => {
    const at = header.indexOf("id: 'chat-title'");
    const pill = header.slice(at, header.indexOf('</Button>', at));
    expect(pill).toMatch(/flex max-w-full min-w-0 items-center/);
    expect(pill).not.toMatch(/flex-1|(?<![-w])w-full/);
    expect(pill).toContain('text-fade');
    expect(pill).not.toContain('truncate');
    expect(header).toContain('flex min-w-0 flex-1 justify-center');
  });
});

describe('the phone conversation side inset', () => {
  it('is ONE token, read by the glass header and by the composer (owner, 2026-12-09)', () => {
    const header = readFileSync('src/lib/components/chat/ChatHeader.svelte', 'utf8');
    const composer = readFileSync('src/lib/components/chat/ChatComposer.svelte', 'utf8');
    expect(css).toMatch(/--chat-side-inset:\s*0\.75rem/);
    expect(header).toMatch(/chat-header-phone[^"]*px-\(--chat-side-inset\)/);
    expect(composer).toContain("'px-(--chat-side-inset)'");
  });
});

describe('the pending-messages pill and the top fade (phone chat)', () => {
  it('draws the catch-up indicator as a glass pill that keeps its live region', () => {
    const pill = ruleBody('.chat-pending-pill');
    expect(pill).toContain('border-radius: 9999px');
    expect(pill).toContain('var(--glass-chrome-bg)');
    expect(pill).toContain('pointer-events: none');
    expect(markup).toMatch(/class="chat-pending-pill"\s+role="status"\s+aria-live="polite"/);
  });

  it('fades the thread under the floating header with one mask, clear of the first message', () => {
    const scroll = ruleBody('.chat-glass-chrome .chat-messages-scroll');
    expect(narrow).toContain('.chat-glass-chrome .chat-messages-scroll');
    expect(scroll).toContain('mask-image: linear-gradient(');
    expect(scroll).toContain('-webkit-mask-image');
    expect(scroll).toContain('--chat-fade-end: calc(var(--chat-header-height, 0px) + 0.5rem)');
    // An eased ramp, not a linear one: many stops, the first still fully transparent, and alpha
    // below 5% a tenth of the way in (a linear ramp has 10% there, which showed as an edge).
    const stops = scroll.match(/calc\(var\(--chat-fade-end\) \* [0-9.]+\)/g) ?? [];
    expect(stops.length).toBeGreaterThanOrEqual(20); // ten stops, in both prefixed and plain mask
    expect(scroll).toMatch(/transparent 0,\s+rgb\(0 0 0 \/ 0\.028\) calc/);
    expect(scroll).toContain('rgb(0 0 0 / 1) calc(var(--chat-fade-end) * 1)');
    // Both properties carry the SAME ramp, or one engine (WebKit takes the prefixed one) loses it.
    const ramp = (prop: string) =>
      scroll.match(new RegExp(`(?<![-\\w])${prop}: (linear-gradient\\([^;]*\\));`))?.[1];
    expect(ramp('mask-image')).toBeTruthy();
    expect(ramp('-webkit-mask-image')).toBe(ramp('mask-image'));
    expect(scroll).toContain('var(--chat-header-height, 0px) + 0.75rem');
  });
});
