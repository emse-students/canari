// @vitest-environment happy-dom
/**
 * BEFORE `mlsReady` ONLY TEXT CAN BE SENT (it is held, `heldSends.ts`): the composer's attach and
 * voice controls are disabled, with a hint, and no picked file leaves the component.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ChatComposer from './ChatComposer.svelte';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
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

describe('a composer whose attachments are locked', () => {
  it('disables attach, poll and voice, says why, and drops a picked file', () => {
    const { target, onFilesSelected } = mountComposer(true);
    const found = controls(target) as HTMLButtonElement[];
    expect(found.length).toBeGreaterThan(0);
    for (const button of found) expect(button.disabled, button.ariaLabel ?? '').toBe(true);
    expect(target.querySelector('[data-attach-locked-hint]')?.textContent?.trim()).toBe(
      m.chat_attach_available_soon()
    );
    pickInto(target);
    expect(onFilesSelected).not.toHaveBeenCalled();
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
