// @vitest-environment happy-dom
/** The editor's picture field: pick uploads at once and reports the URL; remove clears it; a refusal says why. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/utils/Log', () => ({
  Log: { d: vi.fn(), i: vi.fn(), w: vi.fn(), e: vi.fn() },
}));
const upload = vi.hoisted(() => vi.fn());
vi.mock('$lib/canaquiz/api', () => ({ uploadQuizImage: upload }));

import QuestionImageField from './QuestionImageField.svelte';
import { m } from '$lib/paraglide/messages';

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  upload.mockReset();
});

const URL = '/api/media/public/0b6a6d3e-1c2f-4a55-9a1e-3f4d5c6b7a89';
function draw(props: Record<string, unknown>) {
  const app = mount(QuestionImageField, { target: document.body, props: props as never });
  mounted.push(() => unmount(app, { outro: false }));
  flushSync();
}
const pick = async () => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(['x'], 'a.png', { type: 'image/png' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(upload).toHaveBeenCalled());
  await Promise.resolve();
  flushSync();
};

describe('QuestionImageField', () => {
  it('uploads the picked file for the quiz and hands the URL back, busy while it travels', async () => {
    upload.mockResolvedValue({ imageUrl: URL });
    const onChange = vi.fn();
    const onBusyChange = vi.fn();
    draw({ quizId: 'q-1', onChange, onBusyChange });
    await pick();
    expect(upload).toHaveBeenCalledWith('q-1', expect.any(File));
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith(URL, ''));
    expect(onBusyChange.mock.calls.map((c) => c[0])).toEqual([true, false]);
  });

  it('says why a refused upload failed and leaves the question as it was', async () => {
    upload.mockRejectedValue(new Error('boom'));
    const onChange = vi.fn();
    draw({ quizId: null, onChange });
    await pick();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(m.form_builder_image_upload_failed())
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it('offers the alternative text and the removal once a picture is set, and removal clears both', () => {
    const onChange = vi.fn();
    draw({ quizId: 'q-1', imageUrl: URL, imageAlt: 'a plan', onChange });
    expect(document.body.textContent).toContain(m.canaquiz_image_replace());
    const remove = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(m.canaquiz_image_remove())
    )!;
    remove.click();
    expect(onChange).toHaveBeenCalledWith('', '');
  });

  it("serves an answer's picture without an alternative field: the answer text is its alternative", () => {
    draw({
      quizId: 'q-1',
      imageUrl: URL,
      withAlt: false,
      compact: true,
      previewAlt: 'Library',
      onChange: vi.fn(),
    });
    expect(document.querySelector('input[type="text"], input:not([type="file"])')).toBeNull();
    expect(document.querySelector('img')?.getAttribute('alt')).toBe('Library');
  });
});
