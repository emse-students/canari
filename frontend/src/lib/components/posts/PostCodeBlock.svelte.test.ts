// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import PostCodeBlock from './PostCodeBlock.svelte';

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('PostCodeBlock', () => {
  it('draws the code as plain text first, then highlighted when the highlighter arrived', async () => {
    component = mount(PostCodeBlock, {
      target: document.body,
      props: { lang: 'js', text: 'const a = 1;\n' },
    });
    flushSync();
    const code = document.querySelector('code')!;
    expect(code.textContent).toBe('const a = 1;');
    expect(code.querySelector('span')).toBeNull();
    await vi.waitFor(() =>
      expect(code.querySelector('span.hljs-keyword')?.textContent).toBe('const')
    );
    expect(document.body.textContent).toContain('javascript');
  });
});
