import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('ChatArea keyboard dismiss wiring', () => {
  it('mounts swipeDownDismissKeyboard on the thread scroller', () => {
    const src = readFileSync(new URL('./ChatArea.svelte', import.meta.url), 'utf8');
    expect(src).toContain(
      "import { swipeDownDismissKeyboard } from '$lib/actions/swipeDownDismissKeyboard'"
    );
    const scroller = src.match(/<div\s[^>]*?bind:this=\{chatContainer\}[\s\S]*?>/);
    expect(scroller?.[0]).toContain('{@attach fromAction(swipeDownDismissKeyboard)}');
  });
});
