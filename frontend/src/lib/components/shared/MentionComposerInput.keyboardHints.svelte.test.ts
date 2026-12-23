// @vitest-environment happy-dom
/**
 * The editor is prose on every surface that mounts it (messages, comments, live chat), so it asks
 * the system keyboard for sentence capitals and autocorrect EXPLICITLY, never by the platform's
 * default (user, 2026-12-23: a new line did not start with a capital). Codes, search fields, mail
 * addresses and URLs are `Input.svelte` and keep their own `autocapitalize="none"`.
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

describe('MentionComposerInput keyboard hints', () => {
  it('requests sentence capitals and autocorrect', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    app = mount(MentionComposerInput, { target, props: { value: '', onchange: () => {} } });
    flushSync();
    const editor = target.querySelector('[contenteditable]') as HTMLElement;
    expect(editor.getAttribute('autocapitalize')).toBe('sentences');
    expect(editor.getAttribute('autocorrect')).toBe('on');
    expect(editor.getAttribute('spellcheck')).toBe('true');
  });
});
