/**
 * THE CONVERSATION HEADER IS AN OPAQUE BAR IN THE FLOW (owner, 2026-12-08). On the phone apps it was
 * three glass pills floating over the thread: they cut the message text and the native twin truncated
 * the name with room to spare. No rendering test sees the layout, so the gate reads the sources: the
 * floating layer, its reserved height and the native twins must not come back.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/app.css', 'utf8');
const area = readFileSync('src/lib/components/chat/ChatArea.svelte', 'utf8');
const header = readFileSync('src/lib/components/chat/ChatHeader.svelte', 'utf8');
/** The phone branch of the header: from `{#if glass}` to the classic header's comment. */
const phone = header.slice(
  header.indexOf('{#if glass}'),
  header.indexOf('<!-- The classic header')
);

describe('the conversation header on the phone apps', () => {
  it('is opaque and in the flow, not a floating glass layer', () => {
    expect(phone).toContain('bg-cn-surface');
    expect(phone).not.toContain('glass-chrome');
    expect(phone).not.toContain('nativeGlassPiece');
    expect(css).not.toContain('.chat-glass-chrome');
    expect(css).not.toContain('--chat-header-height');
    expect(area).not.toContain('chat-glass-chrome');
    expect(area).not.toContain('--chat-header-height');
  });

  it('gives the name all the room between the buttons and truncates only on overflow', () => {
    expect(phone).toMatch(/data-header-title class="[^"]*min-w-0 flex-1 truncate/);
    expect(phone).toMatch(/onclick=\{openPill\}[\s\S]*?class="[^"]*min-w-0 flex-1/);
  });
});
