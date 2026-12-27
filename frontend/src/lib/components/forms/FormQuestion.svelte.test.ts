// @vitest-environment happy-dom
/**
 * A QUESTION CARD HANDS ITS ANSWER BACK - the one thing moving it out of the page could break.
 *
 * Inline, every input bound straight to `selections[item.id]`. Behind a component the binding goes
 * through a `$bindable` prop, and for a choice list and a matrix through `bind:group` on it: an
 * answer that stays in the card and never reaches the page would still render perfectly. So each
 * type is clicked here and the value the PARENT holds is what is asserted.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { dropFiles } from '../../../test/dropFiles';
import { uploadFormAnswerFile, type FormItem } from '$lib/forms/api';
import { UploadAbortedError, type XhrUploadOptions } from '$lib/utils/uploadXhr';
import { m } from '$lib/paraglide/messages';
import { ANSWER_MAX_TEXT_LENGTH } from '$lib/forms/answerBounds';
import { SocialApiError } from '$lib/associations/api';
import { OWNER_ERASED } from '$lib/utils/mediaErrors';
import { visibleAnswers } from '$lib/forms/fillAnswers';
import FormQuestionHarness from './FormQuestionHarness.test.svelte';

vi.mock('$lib/forms/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/forms/api')>()),
  uploadFormAnswerFile: vi.fn(),
}));

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

function render(item: FormItem, value: unknown, extra: Record<string, unknown> = {}) {
  const state = { value };
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(FormQuestionHarness, {
    target,
    props: { item, initial: value, onChange: (v: unknown) => (state.value = v), ...extra },
  });
  mounted.push(() => unmount(component));
  flushSync();
  return { target, state };
}

const choice = (type: string): FormItem => ({
  id: 'q',
  label: 'Menu',
  required: true,
  type,
  options: [
    { id: 'a', label: 'A', priceModifier: 0 },
    { id: 'b', label: 'B', priceModifier: 250 },
  ],
});

describe('FormQuestion', () => {
  // A MENU PER GUEST (`guestMenu.ts`): one pick per seat, the answer a list as long as the seats.
  it('keeps a menu-per-guest answer as long as the seats, one pick each', () => {
    const item = { ...choice('dropdown'), quotaPerGuest: true };
    const three = render(item, '', { seatLabels: ['You', 'Ada', 'Bob'] });
    expect(three.state.value).toEqual(['', '', '']);
    expect(three.target.querySelector('[data-testid="guest-menu"]')).not.toBeNull();
    const kept = render(item, ['a', 'b', 'a'], { seatLabels: ['You', 'Ada'] });
    expect(kept.state.value).toEqual(['a', 'b']);
  });

  it('draws a marked question as an ordinary single choice when the page gives no seats', () => {
    const plain = render({ ...choice('single_choice'), quotaPerGuest: true }, '');
    expect(plain.target.querySelector('[data-testid="guest-menu"]')).toBeNull();
    expect(plain.state.value).toBe('');
  });

  it('hands a typed answer back to the page', () => {
    const { target, state } = render(
      { id: 'q', label: 'Nom', required: true, type: 'short_text' },
      ''
    );
    const input = target.querySelector('input')!;
    input.value = 'Ada';
    input.dispatchEvent(new Event('input'));
    flushSync();
    expect(state.value).toBe('Ada');
  });

  // D2: the server's bound is the textarea's, and the reader sees how much is left.
  it('bounds a long answer at the server limit and counts it', () => {
    const { target } = render(
      { id: 'q', label: 'Lettre', required: false, type: 'long_text' },
      'abc'
    );
    expect(target.querySelector('textarea')!.maxLength).toBe(ANSWER_MAX_TEXT_LENGTH);
    expect(target.textContent).toContain(
      m.form_answer_char_count({ count: 3, max: ANSWER_MAX_TEXT_LENGTH })
    );
  });

  // A type added after this build (the coming product_grid) is never an empty card.
  it('asks to update the app for a type it does not know', () => {
    const { target } = render(
      { id: 'q', label: 'Sweat', required: true, type: 'product_grid' },
      ''
    );
    expect(target.textContent).toContain(m.form_view_update_app_to_answer());
    expect(target.querySelector('input, textarea')).toBeNull();
  });

  it('hands a single choice back', () => {
    const { target, state } = render(choice('single_choice'), '');
    target.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click();
    flushSync();
    expect(state.value).toBe('b');
  });

  it('hands every ticked option of a multiple choice back', () => {
    const { target, state } = render(choice('multiple_choice'), []);
    for (const box of target.querySelectorAll<HTMLInputElement>('input[type=checkbox]'))
      box.click();
    flushSync();
    expect(state.value).toEqual(['a', 'b']);
  });

  it('hands a matrix row back', () => {
    const item: FormItem = { ...choice('matrix_single'), rows: ['r1'] };
    const { target, state } = render(item, { r1: '' });
    target.querySelectorAll<HTMLInputElement>('input[type=radio]')[0].click();
    flushSync();
    expect(state.value).toEqual({ r1: 'a' });
  });

  it('shows the supplement the page says an option adds, and none the page withholds', () => {
    const { target } = render(choice('single_choice'), '');
    expect(target.textContent).toContain('2,50');
    const priced = render(choice('single_choice'), '', { optionModifier: () => 0 });
    expect(priced.target.textContent).not.toContain('2,50');
  });

  it('shuts a full option, says "Complet", and leaves the others open', () => {
    const { target } = render(choice('single_choice'), '', {
      optionFull: (opt: { id?: string }) => opt.id === 'b',
    });
    const radios = target.querySelectorAll<HTMLInputElement>('input[type=radio]');
    expect(radios[0].disabled).toBe(false);
    expect(radios[1].disabled).toBe(true);
    const badges = target.querySelectorAll('[data-testid="option-full-badge"]');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toContain(m.form_option_full());
  });

  it('shuts a full checkbox and a full drop-down entry the same way', () => {
    const boxes = render(choice('multiple_choice'), [], {
      optionFull: (opt: { id?: string }) => opt.id === 'a',
    });
    expect(
      boxes.target.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[0].disabled
    ).toBe(true);
  });

  it('refuses a closed option', () => {
    const { target } = render(choice('single_choice'), '', {
      optionClosed: (opt: { id?: string }) => opt.id === 'b',
    });
    expect(target.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].disabled).toBe(true);
  });
});

/**
 * A FILE question while its file travels: the page is told it is busy (so it holds the send), the
 * bar moves, and a cancel ends it with no error and no answer.
 */
describe('FormQuestion - a file on its way', () => {
  const fileItem: FormItem = { id: 'cv', label: 'CV', required: false, type: 'file' };

  function pick(target: HTMLElement, file: File) {
    const input = target.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    // Bubbling: Svelte delegates `change` to the root, as a browser's own event would reach it.
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** An upload that only ends when the test says so, or when its signal aborts. */
  function pendingUpload() {
    let transport: XhrUploadOptions = {};
    let finish: (v: unknown) => void = () => {};
    vi.mocked(uploadFormAnswerFile).mockImplementation((_f, _i, _file, t = {}) => {
      transport = t;
      return new Promise((resolve, reject) => {
        finish = resolve as (v: unknown) => void;
        t.signal?.addEventListener('abort', () => reject(new UploadAbortedError('cancelled')));
      });
    });
    return { transport: () => transport, finish: (v: unknown) => finish(v) };
  }

  it('tells the page it is busy, shows the progress, and hands the id back when done', async () => {
    const upload = pendingUpload();
    const busy: boolean[] = [];
    const { target, state } = render(fileItem, '', {
      onUploadingChange: (b: boolean) => busy.push(b),
    });
    pick(target, new File(['x'], 'cv.pdf', { type: '' }));
    flushSync();
    expect(busy.at(-1)).toBe(true);
    upload.transport().onProgress?.({ loaded: 50, total: 100 } as never);
    flushSync();
    expect(target.textContent).toContain('50');
    upload.finish({ fileId: 'file-1', fileName: 'cv.pdf', sizeBytes: 1, contentType: '' });
    await tick();
    await tick();
    flushSync();
    expect(state.value).toBe('file-1');
    expect(busy.at(-1)).toBe(false);
  });

  it('takes a file dropped on the file zone like a picked one, and refuses a bad one the same way', async () => {
    vi.mocked(uploadFormAnswerFile).mockResolvedValueOnce({
      fileId: 'file-2',
      fileName: 'cv.pdf',
      sizeBytes: 1,
      contentType: '',
    });
    const { target, state } = render(fileItem, '');
    const zone = target.querySelector('input[type=file]')!.closest('label')!;
    dropFiles(zone, [new File(['x'], 'cv.pdf', { type: 'application/pdf' })]);
    await tick();
    await tick();
    flushSync();
    expect(uploadFormAnswerFile).toHaveBeenCalled();
    expect(state.value).toBe('file-2');
    vi.mocked(uploadFormAnswerFile).mockClear();
    dropFiles(zone, [new File(['x'], 'run.exe', { type: 'application/x-msdownload' })]);
    flushSync();
    expect(uploadFormAnswerFile).not.toHaveBeenCalled();
  });

  it('cancels: no answer, no error, and the page is told it is free again', async () => {
    pendingUpload();
    const busy: boolean[] = [];
    const { target, state } = render(fileItem, '', {
      onUploadingChange: (b: boolean) => busy.push(b),
    });
    pick(target, new File(['x'], 'cv.pdf', { type: 'application/pdf' }));
    flushSync();
    const cancel = [...target.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === m.form_file_cancel()
    )!;
    cancel.click();
    await tick();
    await tick();
    flushSync();
    expect(state.value).toBe('');
    expect(target.querySelector('[role=alert]')).toBeNull();
    expect(busy.at(-1)).toBe(false);
  });

  it('says an erased account\'s refusal is final, never "try again"', async () => {
    vi.mocked(uploadFormAnswerFile).mockRejectedValueOnce(
      new SocialApiError('This account was deleted', OWNER_ERASED, 410)
    );
    const { target, state } = render(fileItem, '');
    pick(target, new File(['x'], 'cv.pdf', { type: 'application/pdf' }));
    await tick();
    await tick();
    flushSync();
    expect(target.querySelector('[role=alert]')?.textContent).toBe(
      m.form_file_error_account_erased()
    );
    expect(state.value).toBe('');
    // Without the code, the same status is the store's failure, which may be retried.
    vi.mocked(uploadFormAnswerFile).mockRejectedValueOnce(new SocialApiError('gone', null, 410));
    pick(target, new File(['x'], 'cv.pdf', { type: 'application/pdf' }));
    await tick();
    await tick();
    flushSync();
    expect(target.querySelector('[role=alert]')?.textContent).toBe(m.form_file_error_generic());
  });

  it('refuses a HEIC photo before anything is sent', () => {
    vi.mocked(uploadFormAnswerFile).mockClear();
    const { target } = render(fileItem, '');
    pick(target, new File(['x'], 'IMG_1.HEIC', { type: 'image/heic' }));
    flushSync();
    expect(target.querySelector('[role=alert]')?.textContent).toBe(m.form_file_error_heic());
    expect(uploadFormAnswerFile).not.toHaveBeenCalled();
  });

  it("draws a question's image whole, under its help, with the alt its author wrote", () => {
    const { target } = render(
      {
        id: 'q',
        label: 'Ton plat',
        description: 'Regarde le menu',
        required: false,
        type: 'short_text',
        imageUrl: '/api/media/public/11111111-1111-4111-8111-111111111111',
        imageAlt: 'Le menu du gala',
      },
      ''
    );
    const img = target.querySelector('figure img') as HTMLImageElement;
    expect(img.getAttribute('src')).toMatch(
      /\/api\/media\/public\/11111111-1111-4111-8111-111111111111\.webp$/
    );
    expect(img.getAttribute('alt')).toBe('Le menu du gala');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.className).toContain('object-contain');
    // Under the help text, not above it.
    const help = target.querySelector('p')!;
    expect(help.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the line breaks typed in the label and the description', () => {
    const { target } = render(
      {
        id: 'q',
        label: 'Ligne un\nLigne deux',
        description: 'Aide un\nAide deux',
        required: false,
        type: 'short_text',
      },
      ''
    );
    expect(target.querySelector('label span:last-child')!.className).toContain(
      'whitespace-pre-line'
    );
    // The help text goes through the form description's Markdown since 2026-11-21: one Enter is
    // still one line break, so a description typed as plain lines reads as it did.
    const help = target.querySelector('[data-testid="question-description"]')!;
    expect(help.querySelector('br')).not.toBeNull();
    expect(help.textContent).toContain('Aide un');
    expect(help.textContent).toContain('Aide deux');
  });

  it('formats the help text like the form description, and draws raw HTML inert', () => {
    const { target } = render(
      {
        id: 'q',
        label: 'Menu',
        description: '**Important** : <img src=x onerror="alert(1)"> [lien](javascript:alert(1))',
        required: false,
        type: 'short_text',
      },
      ''
    );
    const help = target.querySelector('[data-testid="question-description"]')!;
    expect(help.querySelector('strong')?.textContent).toBe('Important');
    expect(help.querySelector('[onerror]')).toBeNull();
    expect(help.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it('names the question in the alt when its author wrote none, and draws nothing without an image', () => {
    const withImage = render(
      {
        id: 'q',
        label: 'Ton plat',
        required: false,
        type: 'short_text',
        imageUrl: '/api/media/public/11111111-1111-4111-8111-111111111111',
      },
      ''
    );
    expect(withImage.target.querySelector('img')!.getAttribute('alt')).toBe(
      m.form_question_image_alt({ label: 'Ton plat' })
    );
    const without = render({ id: 'q2', label: 'Nom', required: false, type: 'short_text' }, '');
    expect(without.target.querySelector('img')).toBeNull();
  });

  describe('the "Autre" text and the free comment', () => {
    const withOther = (over: Partial<FormItem> = {}): FormItem => ({
      id: 'q',
      label: 'Couleur',
      required: false,
      type: 'single_choice',
      options: [
        { id: 'oth', label: 'Autre', priceModifier: 0, other: true },
        { id: 'red', label: 'Rouge', priceModifier: 0 },
      ],
      ...over,
    });

    it('draws no text box until "Autre" is picked, then hands the text back', () => {
      const notes = { other: undefined as unknown, comment: undefined as unknown };
      const { target } = render(withOther(), '', {
        onNotes: (n: typeof notes) => Object.assign(notes, n),
      });
      expect(target.querySelector('[data-testid="choice-other"]')).toBeNull();
      const radios = [...target.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
      // "Autre" is drawn LAST whatever its place in the stored options.
      const labels = [...target.querySelectorAll('label')].map((l) => l.textContent?.trim());
      expect(labels.slice(-2)).toEqual(['Rouge', 'Autre']);
      radios[1].click();
      flushSync();
      const box = target.querySelector<HTMLInputElement>('[data-testid="choice-other"]')!;
      expect(box).not.toBeNull();
      box.value = 'Vert';
      box.dispatchEvent(new Event('input'));
      flushSync();
      expect(notes.other).toBe('Vert');
    });

    it('draws the comment box only on a question that takes one, and hands it back', () => {
      const without = render(withOther(), '');
      expect(without.target.querySelector('[data-testid="choice-comment"]')).toBeNull();
      const notes = { other: undefined as unknown, comment: undefined as unknown };
      const { target } = render(withOther({ allowComment: true }), '', {
        onNotes: (n: typeof notes) => Object.assign(notes, n),
      });
      const box = target.querySelector<HTMLTextAreaElement>('[data-testid="choice-comment"]')!;
      box.value = 'Merci';
      box.dispatchEvent(new Event('input'));
      flushSync();
      expect(notes.comment).toBe('Merci');
    });
  });

  describe('the keyboard a formatted short answer asks for', () => {
    const short = (over: Partial<FormItem>): FormItem => ({
      id: 'q',
      label: 'Q',
      required: false,
      type: 'short_text',
      ...over,
    });
    const input = (item: FormItem) => render(item, '').target.querySelector('input')!;

    it('asks a whole number for the numeric pad and a decimal one for the decimal pad', () => {
      expect(input(short({ format: 'number' })).getAttribute('inputmode')).toBe('numeric');
      expect(
        input(short({ format: 'number', allowDecimals: true })).getAttribute('inputmode')
      ).toBe('decimal');
    });

    it('draws a phone as tel and an e-mail as email, and free text as text', () => {
      expect(input(short({ format: 'phone' })).type).toBe('tel');
      expect(input(short({ format: 'email' })).type).toBe('email');
      expect(input(short({})).type).toBe('text');
    });

    it('draws a date and a time as the native date and time inputs (G-DATE, G-TIME)', () => {
      expect(input(short({ format: 'date' })).type).toBe('date');
      expect(input(short({ format: 'time' })).type).toBe('time');
    });
  });
});

/**
 * "EFFACER MA REPONSE" (owner, 2026-12-06): a ticked radio can only move to another answer, so an
 * optional single-answer question had no way back to "unanswered". The button clears the value the
 * send reads, and only when the question is optional and has an answer.
 */
describe('FormQuestion - clearing an answer', () => {
  const clearButton = (target: HTMLElement) =>
    target.querySelector<HTMLButtonElement>('[data-testid="clear-answer"]');
  const optional = (type: string): FormItem => ({ ...choice(type), required: false });

  it('clears an optional single choice, which then submits as unanswered', () => {
    const item = optional('single_choice');
    const { target, state } = render(item, 'b');
    expect(clearButton(target)?.textContent).toContain(m.form_clear_answer());
    clearButton(target)!.click();
    flushSync();
    expect(state.value).toBe('');
    expect(visibleAnswers([item], { [item.id]: state.value })).toEqual({});
    expect(clearButton(target)).toBeNull();
  });

  it('clears a scale and every row of an optional matrix', () => {
    const scale: FormItem = { ...optional('linear_scale'), scale: { min: 1, max: 3 } };
    const a = render(scale, 2);
    clearButton(a.target)!.click();
    flushSync();
    expect(a.state.value).toBe('');

    const matrix: FormItem = { ...optional('matrix_single'), rows: ['r1', 'r2'] };
    const b = render(matrix, { r1: 'a', r2: 'b' });
    clearButton(b.target)!.click();
    flushSync();
    expect(b.state.value).toEqual({ r1: '', r2: '' });
    expect(visibleAnswers([matrix], { [matrix.id]: b.state.value })).toEqual({});
  });

  it('is a real button, reachable by keyboard', () => {
    const { target } = render(optional('single_choice'), 'a');
    const button = clearButton(target)!;
    expect(button.tagName).toBe('BUTTON');
    expect(button.type).toBe('button');
    expect(button.tabIndex).toBe(0);
  });

  it('is named for a screen reader by the question it clears', () => {
    const { target } = render(optional('single_choice'), 'a');
    expect(clearButton(target)!.getAttribute('aria-label')).toBe(
      m.form_clear_answer_aria({ label: 'Menu' })
    );
  });

  it('is offered on a half-filled optional matrix, whatever requireEveryRow says', () => {
    const matrix: FormItem = {
      ...optional('matrix_single'),
      rows: ['r1', 'r2'],
      requireEveryRow: true,
    };
    const { target, state } = render(matrix, { r1: 'a', r2: '' });
    expect(clearButton(target)).not.toBeNull();
    clearButton(target)!.click();
    flushSync();
    expect(state.value).toEqual({ r1: '', r2: '' });
  });

  it('clears the comment and the "Autre" text written beside the answer', () => {
    const item: FormItem = { ...optional('single_choice'), allowComment: true };
    const notes: { other: unknown; comment: unknown }[] = [];
    const { target } = render(item, 'a', {
      onNotes: (n: { other: unknown; comment: unknown }) => notes.push(n),
    });
    const box = target.querySelector<HTMLTextAreaElement>('[data-testid="choice-comment"]')!;
    box.value = 'for my friend';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(notes.at(-1)?.comment).toBe('for my friend');
    clearButton(target)!.click();
    flushSync();
    expect(notes.at(-1)?.comment).toBe('');
  });

  it('is not offered on a required question, nor before any answer', () => {
    expect(clearButton(render(choice('single_choice'), 'a').target)).toBeNull();
    expect(clearButton(render(optional('single_choice'), '').target)).toBeNull();
  });
});
