// @vitest-environment happy-dom
/**
 * BEFORE `mlsReady` ONLY TEXT CAN BE SENT (it is held, `heldSends.ts`): the composer's attach and
 * voice controls are disabled, with a hint, and no picked file leaves the component.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ChatComposer from './ChatComposer.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { m } from '$lib/paraglide/messages';
import { dismissToast, showToast, toastStore } from '$lib/stores/toast.svelte';
import { dispatchKeyboardMedia } from '$lib/utils/keyboardMedia';

// The phone apps' "+" exists only on glass chrome; off, the composer is the website's.
const env = vi.hoisted(() => ({ app: false }));
vi.mock('$lib/mobile/glassChrome', () => ({ usesGlassChrome: () => env.app }));

const mounted: (() => void)[] = [];
const originalMatchMedia = window.matchMedia;

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  if (toastStore.current) dismissToast(toastStore.current.id);
  env.app = false;
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

function mountComposer(attachmentsLocked: boolean) {
  const onFilesSelected = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(ChatComposer, {
    target,
    props: {
      messageText: '',
      onMessageChange: () => {},
      onSend: () => {},
      onFilesSelected,
      onSendVoiceNote: () => {},
      onCreatePoll: () => {},
      attachmentsLocked,
    },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return { target, onFilesSelected };
}

/** Every button able to attach: the paperclip, the poll and the microphone. */
const controls = (target: HTMLElement) =>
  [
    m.chat_attach_file_label(),
    m.chat_create_poll_label(),
    m.chat_record_voice_message_label(),
  ].flatMap((label) => [...target.querySelectorAll(`button[aria-label="${label}"]`)]);

function pickInto(target: HTMLElement) {
  const input = target.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input, 'no file input to pick into').not.toBeNull();
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.txt')] });
  input!.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

// The menu fades; happy-dom rejects a cancelled animation, see the helper.
afterAll(adoptTransitionAnimations());

const picture = new File([new Uint8Array([1])], 'p.png', { type: 'image/png' });

/** A transfer shaped like the browser's, carrying one picture. */
const transfer = () => ({
  files: [picture],
  items: [],
  types: ['Files'],
  getData: () => '',
  dropEffect: 'none',
});

/** Dispatches a paste or a drop carrying a picture on `el`. */
function carry(el: Element, type: 'paste' | 'drop') {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', {
    value: transfer(),
  });
  el.dispatchEvent(event);
  flushSync();
}

function expectRefused(onFilesSelected: ReturnType<typeof vi.fn>) {
  expect(toastStore.current?.message).toBe(m.chat_attach_available_soon());
  expect(onFilesSelected).not.toHaveBeenCalled();
}

const editorOf = (target: HTMLElement) =>
  target.querySelector<HTMLElement>('[contenteditable="true"]')!;

describe('a file offered to a locked composer', () => {
  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));

  it('pasted into the editor is refused and said', () => {
    const { target, onFilesSelected } = mountComposer(true);
    carry(editorOf(target), 'paste');
    expectRefused(onFilesSelected);
  });

  it('dropped on the editor is refused and said', () => {
    const { target, onFilesSelected } = mountComposer(true);
    carry(editorOf(target), 'drop');
    expectRefused(onFilesSelected);
  });

  it('dragged as a web image address onto the editor is refused without any request', () => {
    const { target, onFilesSelected } = mountComposer(true);
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
    // One of Canari's own hosts, which an unlocked composer WOULD fetch.
    const address = `${location.origin}/cat.png`;
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        ...transfer(),
        files: [],
        types: ['text/uri-list'],
        getData: (type: string) => (type === 'text/uri-list' ? address : ''),
      },
    });
    const before = showToast('marker', 'info')!;
    editorOf(target).dispatchEvent(event);
    flushSync();

    expect(fetched).not.toHaveBeenCalled();
    expectRefused(onFilesSelected);
    expect(toastStore.current?.id, 'more than one toast').toBe(before + 1);
  });

  it('dropped on the composer panel is refused and said', () => {
    const { target, onFilesSelected } = mountComposer(true);
    carry(target.querySelector('.chat-composer-panel')!, 'drop');
    expectRefused(onFilesSelected);
  });

  it('finds no entry in the native "+" menu, and its inputs refuse what they are handed', () => {
    env.app = true;
    window.matchMedia = ((query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    const { target, onFilesSelected } = mountComposer(true);
    const plus = target.querySelector<HTMLButtonElement>(
      `button[aria-label="${m.chat_composer_add_label()}"]`
    );
    expect(plus, 'no native "+"').not.toBeNull();
    plus!.click();
    flushSync();
    expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
    const input = target.querySelector<HTMLInputElement>('input[data-attach-source]')!;
    Object.defineProperty(input, 'files', { value: [picture] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    expectRefused(onFilesSelected);
  });

  it('committed by the keyboard is refused with the same words, not the keyboard ones', () => {
    const { target, onFilesSelected } = mountComposer(true);
    const outcome = dispatchKeyboardMedia(
      { mime: 'image/gif', name: 'g.gif', data: btoa('x') },
      editorOf(target)
    );
    expect(outcome).toBe('refused');
    expectRefused(onFilesSelected);
  });
});

describe('a composer whose attachments are locked', () => {
  it('disables attach, poll and voice, says why, and drops a picked file', () => {
    const { target, onFilesSelected } = mountComposer(true);
    const found = controls(target) as HTMLButtonElement[];
    expect(found.length).toBeGreaterThan(0);
    for (const button of found) expect(button.disabled, button.ariaLabel ?? '').toBe(true);
    expect(target.querySelector('[data-attach-locked-hint]')?.textContent?.trim()).toBe(
      m.chat_attach_available_soon()
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    pickInto(target);
    expectRefused(onFilesSelected);
  });

  it('is an ordinary composer once unlocked', () => {
    const { target, onFilesSelected } = mountComposer(false);
    for (const button of controls(target) as HTMLButtonElement[]) {
      expect(button.disabled, button.ariaLabel ?? '').toBe(false);
    }
    expect(target.querySelector('[data-attach-locked-hint]')).toBeNull();
    pickInto(target);
    expect(onFilesSelected).toHaveBeenCalledTimes(1);
  });
});
