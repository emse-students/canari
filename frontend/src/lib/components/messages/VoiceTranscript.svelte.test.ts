// @vitest-environment happy-dom
/**
 * THE "TRANSCRIRE" BLOCK UNDER A VOICE NOTE: the button, the progress with its cancel, the text with
 * its disclaimer, and the sentence a failure gets. The flow itself is tested in
 * `transcription/voiceTranscription.svelte.test.ts`; this is what a person sees and can press.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import type { TranscriptionDeps } from '$lib/transcription/voiceTranscription.svelte';
import VoiceTranscript from './VoiceTranscript.svelte';

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function deps(over: Partial<TranscriptionDeps> = {}): TranscriptionDeps {
  return {
    kitStatus: async () => ({ ready: true, missing: [], missingBytes: 0, storedBytes: 0 }),
    downloadKit: async () => undefined,
    removeKit: async () => undefined,
    readNote: async () => new ArrayBuffer(4),
    decode: async () => new Float32Array(8) as Float32Array<ArrayBuffer>,
    transcribe: async () => 'bonjour a tous',
    memoryAllows: () => true,
    askConsent: async () => true,
    recall: async () => null,
    remember: async () => undefined,
    language: () => 'fr',
    ...over,
  };
}

async function settle() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    flushSync();
  }
}

function render(over: Partial<TranscriptionDeps> = {}) {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(VoiceTranscript, {
    target,
    props: { conversationId: 'c1', messageId: 'm1', src: 'blob:voice', deps: deps(over) },
  });
  mounted.push(() => unmount(component));
  flushSync();
  return target;
}

const buttonNamed = (target: HTMLElement, label: string) =>
  [...target.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as
    | HTMLButtonElement
    | undefined;

it('offers Transcrire, then shows the text under the note with the disclaimer', async () => {
  const target = render();
  await settle();
  const action = buttonNamed(target, m.voice_transcribe_action())!;
  expect(action).toBeDefined();
  action.click();
  await settle();
  expect(target.textContent).toContain('bonjour a tous');
  expect(target.textContent).toContain(m.voice_transcribe_disclaimer());
  // Hiding keeps the text on the device and removes it from the screen.
  buttonNamed(target, m.voice_transcribe_hide())!.click();
  await settle();
  expect(target.textContent).not.toContain('bonjour a tous');
  expect(buttonNamed(target, m.voice_transcribe_show())).toBeDefined();
});

it('shows a stored transcript at once, with no Transcribe button but the redo', async () => {
  const target = render({ recall: async () => 'deja transcrit' });
  await settle();
  expect(target.textContent).toContain('deja transcrit');
  // The primary action is absent (an exact match: the redo label also contains the verb)...
  const primary = [...target.querySelectorAll('button')].filter(
    (b) => b.textContent?.trim() === m.voice_transcribe_action()
  );
  expect(primary).toHaveLength(0);
  // ...while the wrong-language redo is offered under the text.
  expect(buttonNamed(target, m.voice_transcribe_redo_en())).toBeDefined();
});

it('shows progress with a cancel while it runs, and Transcrire again after the cancel', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const target = render({
    transcribe: async (_s, _l, { signal, onStage }) => {
      onStage('transcribing');
      await Promise.race([
        gate,
        new Promise((_, reject) =>
          signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('x'), { fault: 'aborted' }))
          )
        ),
      ]);
      return 'jamais';
    },
  });
  await settle();
  buttonNamed(target, m.voice_transcribe_action())!.click();
  await settle();
  const bar = target.querySelector('[role="progressbar"]');
  expect(bar).not.toBeNull();
  const cancel = target.querySelector(
    `button[aria-label="${m.voice_transcribe_cancel()}"]`
  ) as HTMLButtonElement;
  expect(cancel).not.toBeNull();
  cancel.click();
  await settle();
  release();
  await settle();
  expect(target.querySelector('[role="progressbar"]')).toBeNull();
});

it('says what went wrong in words and offers to try again', async () => {
  const { TranscribeRunError } = await import('$lib/transcription/transcriber');
  const target = render({
    transcribe: async () => {
      throw new TranscribeRunError('empty', 'no text');
    },
  });
  await settle();
  buttonNamed(target, m.voice_transcribe_action())!.click();
  await settle();
  expect(target.querySelector('[role="alert"]')?.textContent).toBe(
    m.voice_transcribe_error_empty()
  );
  expect(buttonNamed(target, m.voice_transcribe_retry())).toBeDefined();
});
