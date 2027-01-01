<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import type { FormItem, FormOption } from '$lib/forms/api';
  import { formatAmount, isItemAnswered, pickedOther } from '$lib/forms/fillAnswers';
  import Picker from '$lib/components/ui/Picker.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import { Ban, CircleAlert, Paperclip, Upload, X } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { inGuestVoice } from '$lib/forms/guestVoice';
  import { composerDropZone } from '$lib/utils/composerDropZone';
  import DropOverlay from '$lib/components/shared/DropOverlay.svelte';
  import { uploadFormAnswerFile, type UploadedAnswerFile } from '$lib/forms/api';
  import {
    FILE_RETENTION_DEFAULT_DAYS,
    FORM_FILE_ACCEPT,
    FORM_FILE_MAX_BYTES,
    GUEST_FILE_FORM_QUOTA,
    GUEST_FILE_GLOBAL_QUOTA,
    GUEST_FILE_MAX_BYTES,
    pickedFileProblem,
  } from '$lib/forms/fileQuestion';
  import { refusalCode, refusalStatus } from '$lib/utils/apiRefusal';
  import { OWNER_ERASED } from '$lib/utils/mediaErrors';
  import { UploadAbortedError, type XhrUploadOptions } from '$lib/utils/uploadXhr';
  import { Log } from '$lib/utils/Log';
  import { associationLogoSrc } from '$lib/associations/api';
  import { questionImageAlt } from '$lib/forms/questionImage';
  import ProfileBioMarkdown from '$lib/components/profile/ProfileBioMarkdown.svelte';
  import { ANSWER_MAX_TEXT_LENGTH } from '$lib/forms/answerBounds';
  import { isGuestMenu, resizeGuestMenu } from '$lib/forms/guestMenu';

  /**
   * ONE QUESTION OF A FORM BEING FILLED IN - its card, its label and the input its type calls for.
   *
   * It was 220 lines inline in `routes/forms/[id]/+page.svelte`, with the option row of a single
   * and a multiple choice written out twice. It knows nothing about pricing rules: the page says
   * what an option adds and whether it is closed, through the two callbacks, because only the page
   * holds the grid slice that decides it. A form with no grid passes neither.
   */
  interface Props {
    item: FormItem;
    /** Position in the list the reader sees, shown as the question number. */
    index: number;
    /** The answer, bound: a string, a number, an id list, or a row map for a matrix. */
    value: any;
    /** What is typed beside the "Autre" option, bound (a choice question with one). */
    other?: string;
    /** The free comment, bound (a choice question that takes one, `item.allowComment`). */
    comment?: string;
    /** No input accepts a change - the form is sent, or not open yet. */
    disabled: boolean;
    /** Scopes the radio groups, so two forms on one screen never share a `name`. */
    formId: string;
    /** Currency the supplements are written in. */
    currency?: string;
    /** What choosing this option adds, in cents. Defaults to the option's own supplement. */
    optionModifier?: (item: FormItem, opt: FormOption) => number;
    /** Whether this option leads to a combination the form does not offer. Defaults to never. */
    optionClosed?: (opt: FormOption) => boolean;
    /** Whether this option has no place left (G-QUOTA): shut and badged "Complet". Defaults to never. */
    optionFull?: (opt: FormOption) => boolean;
    /**
     * The seats of the answer, one label each (the respondent, then the guests): a question marked
     * `quotaPerGuest` then draws ONE pick per seat and `value` is the list of them (`guestMenu.ts`).
     * Absent: the question is answered once for the whole party, as any single choice.
     */
    seatLabels?: string[];
    /** Days a FILE question's file is kept after the answer, said under the picker. */
    fileRetentionDays?: number;
    /** Told whenever a FILE question starts or stops uploading, so the page can hold the send. */
    onUploadingChange?: (uploading: boolean) => void;
    /**
     * Where a FILE question's file goes. Defaults to this form's upload; a booking space passes its
     * own (`uploadBookingAnswerFile`), the card being the same.
     */
    uploadFile?: (
      itemId: string,
      file: File,
      transport: XhrUploadOptions
    ) => Promise<UploadedAnswerFile>;
    /** The line under a FILE picker: who reads the file and when it goes. Defaults to the form's. */
    fileHint?: string;
    /** The largest file this question takes, in bytes: 8 MiB for a member, 5 MB for a guest. */
    fileMaxBytes?: number;
    /** What a 429 (too many files uploaded and not sent) reads as. Defaults to the form's. */
    fileTooManyError?: string;
    /**
     * Why the page refused to send because of THIS question - said under it, the card drawn in the
     * error colour. Null when the question is not the one at fault.
     */
    error?: string | null;
  }

  let {
    item,
    index,
    value = $bindable(),
    other = $bindable(),
    comment = $bindable(),
    disabled,
    formId,
    currency = 'eur',
    optionModifier = (_item, opt) => opt.priceModifier,
    optionClosed = () => false,
    optionFull = () => false,
    seatLabels,
    fileRetentionDays = FILE_RETENTION_DEFAULT_DAYS,
    onUploadingChange,
    uploadFile = (itemId, file, transport) => uploadFormAnswerFile(formId, itemId, file, transport),
    fileHint,
    fileTooManyError,
    fileMaxBytes = FORM_FILE_MAX_BYTES,
    error = null,
  }: Props = $props();
  /** The public form says "vous" (owner, 2026-12-18); a member's page keeps "tu". */
  const guest = inGuestVoice();

  /**
   * A FILE question: the file is uploaded the moment it is picked, and the answer is the id the
   * server returns - the server accepts that id only from this member, for this question. The name
   * shown is the one the server filed it under; an answer restored without it reads as a word.
   *
   * While it travels the card shows how much has left and offers to cancel, and the page is told
   * (`onUploadingChange`) so it refuses to send the answer until the file has an id - a form sent
   * mid-upload would go without the file, or without an optional one the member thinks is attached.
   * A question that disappears mid-upload (its condition stops holding) cancels its upload.
   */
  let pickedName = $state<string | null>(null);
  let upload = $state.raw<{ controller: AbortController; percent: number | null } | null>(null);
  let fileError = $state<string | null>(null);
  const uploading = $derived(upload !== null);
  /** The question's image, absolute on a native shell (`associationLogoSrc` prefixes the media base). */
  const questionImageSrc = $derived(associationLogoSrc(item.imageUrl));

  $effect(() => {
    onUploadingChange?.(uploading);
  });
  $effect(() => () => {
    // On unmount only: an upload still running belongs to a question nobody sees any more.
    upload?.controller.abort();
    onUploadingChange?.(false);
  });

  async function onFilePicked(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    // Cleared at once, so picking the same file again after a refusal fires `change` again.
    input.value = '';
    if (!file) return;
    await takeFile(file);
  }

  /** True while a file is dragged over the file zone. */
  let dropActive = $state(false);

  /** ONE answer file, picked or dropped: the same refusal, then the same upload. */
  async function takeFile(file: File) {
    if (disabled || uploading) return;
    fileError = pickedFileProblem(file, fileMaxBytes);
    if (fileError) {
      Log.d(
        'FormQuestion',
        `file refused before upload: ${file.type || 'no type'} ${file.name.split('.').pop()}, ${file.size} B`
      );
      return;
    }
    const current = { controller: new AbortController(), percent: null as number | null };
    upload = current;
    try {
      const uploaded = await uploadFile(item.id, file, {
        signal: current.controller.signal,
        onProgress: ({ loaded, total }) => {
          // Only the upload still in flight may move the bar; a cancelled one's late event may not.
          if (upload?.controller === current.controller && total > 0) {
            upload = { ...upload, percent: Math.min(100, Math.round((loaded / total) * 100)) };
          }
        },
      });
      value = uploaded.fileId;
      pickedName = uploaded.fileName;
      Log.d('FormQuestion', `file uploaded for ${item.id}: ${uploaded.sizeBytes} B stored`);
    } catch (e) {
      if (e instanceof UploadAbortedError) {
        Log.d('FormQuestion', `file upload cancelled for ${item.id}`);
        return;
      }
      const status = refusalStatus(e);
      const code = refusalCode(e);
      Log.d(
        'FormQuestion',
        `file upload failed for ${item.id}: status ${status ?? 'none'} code ${code ?? 'none'}`
      );
      // A final refusal says so - never "try again": the account this session belongs to was erased.
      fileError =
        code === OWNER_ERASED
          ? m.form_file_error_account_erased()
          : code === GUEST_FILE_FORM_QUOTA
            ? m.form_file_error_guest_form_quota()
            : code === GUEST_FILE_GLOBAL_QUOTA
              ? m.form_file_error_guest_unavailable()
              : status === 413
                ? fileMaxBytes === GUEST_FILE_MAX_BYTES
                  ? m.form_file_error_size_guest()
                  : m.form_file_error_size()
                : status === 429
                  ? (fileTooManyError ?? m.form_file_error_too_many())
                  : m.form_file_error_generic();
    } finally {
      if (upload?.controller === current.controller) upload = null;
    }
  }

  function cancelUpload() {
    Log.d('FormQuestion', `cancelling the file upload of ${item.id}`);
    upload?.controller.abort();
  }

  function removeFile() {
    Log.d('FormQuestion', `file removed from ${item.id}`);
    value = '';
    pickedName = null;
    fileError = null;
  }

  /** A menu per guest: one pick per seat, the answer a list kept as long as the seats. */
  const perGuest = $derived(isGuestMenu(item) && seatLabels !== undefined);
  $effect(() => {
    if (!perGuest || !seatLabels) return;
    const next = resizeGuestMenu(value, seatLabels.length);
    if (JSON.stringify(next) !== JSON.stringify(value)) {
      Log.d(
        'FormQuestion',
        `question ${item.id}: menu per guest resized to ${next.length} seat(s)`
      );
      value = next;
    }
  });

  /** A closed combination or a full option: shut either way. */
  const shut = (opt: FormOption) => optionClosed(opt) || optionFull(opt);

  /**
   * A dropdown's choices, each read as the option label plus what it changes: closed, or its
   * supplement. An option saved without an id falls back to its label, as a `<select>` did.
   */
  function dropdownOptions(): PickerOption[] {
    return orderedOptions.map((opt) => {
      const full = optionFull(opt);
      const closed = optionClosed(opt) || full;
      const modifier = optionModifier(item, opt);
      const suffix = full
        ? ` - ${m.form_option_full()}`
        : closed
          ? ` - ${m.form_grid_cell_unavailable()}`
          : modifier > 0
            ? ` (+${formatAmount(modifier, currency)})`
            : modifier < 0
              ? ` (${formatAmount(modifier, currency)})`
              : '';
      return { value: opt.id ?? opt.label, label: `${opt.label}${suffix}`, disabled: closed };
    });
  }

  /**
   * What a short text box asks the keyboard for: a number's decimal pad, a phone's dial pad, an
   * e-mail's `@` key. A number stays `type=text`: `type=number` swallows a typed comma in some
   * locales and shows spinners nobody wants on an age; the shared judgement reads `3,5` itself.
   */
  const shortInput = $derived(
    item.format === 'number'
      ? {
          type: 'text',
          inputmode: (item.allowDecimals ? 'decimal' : 'numeric') as 'decimal' | 'numeric',
          autocomplete: 'off' as const,
        }
      : item.format === 'phone'
        ? { type: 'tel', inputmode: 'tel' as const, autocomplete: 'tel' as const }
        : item.format === 'email'
          ? { type: 'email', inputmode: 'email' as const, autocomplete: 'email' as const }
          : item.format === 'date' || item.format === 'time'
            ? { type: item.format, inputmode: undefined, autocomplete: 'off' as const }
            : { type: 'text', inputmode: undefined, autocomplete: undefined }
  );

  /** The options as drawn: the "Autre" one always last, wherever the manager put it. */
  const orderedOptions = $derived([
    ...(item.options ?? []).filter((opt) => !opt.other),
    ...(item.options ?? []).filter((opt) => opt.other),
  ]);
  /** The text box beside "Autre" shows while "Autre" is what the person picked. */
  const otherPicked = $derived(pickedOther(item, value));

  /**
   * "Effacer ma reponse" (owner, 2026-12-06): a radio, once ticked, can only move to another answer,
   * so an OPTIONAL single-answer question offered no way back to "unanswered". The button clears the
   * very value the send reads (`''`, the empty selection of `initialSelections`), so the question
   * counts as unanswered and the prices and conditions that read it recompute. A required question
   * never offers it: its answer is owed.
   */
  const clearable = $derived(
    !item.required &&
      !disabled &&
      ['single_choice', 'single', 'dropdown', 'linear_scale', 'matrix_single'].includes(
        item.type
      ) &&
      hasAnyAnswer(item, value)
  );

  /**
   * Whether anything is picked. A matrix with `requireEveryRow` counts as answered only when EVERY
   * row is (`isItemAnswered`), but a half-filled one still holds picks the person may want gone.
   */
  function hasAnyAnswer(question: FormItem, picked: unknown): boolean {
    if (question.type === 'matrix_single') {
      return Object.values((picked ?? {}) as Record<string, unknown>).some((cell) => !!cell);
    }
    return isItemAnswered(question, picked);
  }

  /** The answer AND the comment and "Autre" text written beside it: they describe the answer. */
  function clearAnswer() {
    Log.d('FormQuestion', `answer of ${item.id} cleared by the person`);
    value =
      item.type === 'matrix_single'
        ? Object.fromEntries((item.rows ?? []).map((row) => [row, '']))
        : '';
    comment = '';
    other = '';
  }

  const scaleValues = $derived(
    Array.from(
      { length: (item.scale?.max || 5) - (item.scale?.min || 1) + 1 },
      (_, i) => (item.scale?.min || 1) + i
    )
  );
</script>

<!-- What an option says beside its label: closed, or the supplement it adds. Shown rather than
     hidden when closed: an option that vanishes reads as a bug, and the person needs to see the
     choice exists but is closed to them. -->
{#snippet optionBadge(opt: FormOption)}
  {#if optionFull(opt)}
    <span
      class="text-text-muted bg-cn-border/50 flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold"
      data-testid="option-full-badge"
    >
      <Ban size={11} />{m.form_option_full()}
    </span>
  {:else if optionClosed(opt)}
    <span
      class="text-text-muted bg-cn-border/50 flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold"
    >
      <Ban size={11} />{m.form_grid_cell_unavailable()}
    </span>
  {:else if optionModifier(item, opt) !== 0}
    <span class="text-cn-dark bg-accent/20 shrink-0 rounded-full px-2 py-0.5 text-xs font-bold">
      {optionModifier(item, opt) > 0 ? '+' : ''}{formatAmount(optionModifier(item, opt), currency)}
    </span>
  {/if}
{/snippet}

<div
  id={`q-${item.id}`}
  class="rounded-2xl bg-(--cn-surface) p-4 shadow-sm sm:px-6 sm:py-5 {error
    ? 'border-red-err border-2'
    : 'border-cn-border border'}"
>
  <!-- svelte-ignore a11y_label_has_associated_control -->
  <label class="mb-1.5 flex items-start gap-2">
    <span
      class="text-text-muted bg-cn-border/50 text-2xs mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 font-bold tabular-nums"
    >
      {index + 1}
    </span>
    <span class="text-text-main text-base leading-snug font-bold whitespace-pre-line">
      {item.label}
      {#if item.required}<span class="text-red-err ml-0.5" aria-hidden="true">*</span>{/if}
    </span>
  </label>

  {#if item.description?.trim()}
    <!-- The form description's renderer (2026-11-21): one Markdown for everything an organiser
         writes on a form. One Enter is still one line break (`normalizePostLineBreaks`), so a help
         text typed as plain lines reads as it did; the ancestor override keeps it small and muted. -->
    <div
      class="[&_.post-markdown]:text-text-muted mb-3 ml-6 [&_.post-markdown]:text-xs"
      data-testid="question-description"
    >
      <ProfileBioMarkdown source={item.description} />
    </div>
  {/if}

  {#if questionImageSrc}
    <!-- The whole picture, never cropped: a question's image is often what it asks about (a plan,
         a menu). Its src goes through the public media base, so a native shell reaches the API. -->
    <figure class="border-cn-border/60 bg-cn-bg mb-3 ml-6 overflow-hidden rounded-lg border">
      <img
        src={questionImageSrc}
        alt={questionImageAlt(item)}
        class="mx-auto block h-auto max-h-96 w-auto max-w-full object-contain"
        loading="lazy"
        decoding="async"
      />
    </figure>
  {/if}

  {#if item.type === 'short_text'}
    <Input
      type={shortInput.type}
      inputmode={shortInput.inputmode}
      autocomplete={shortInput.autocomplete}
      bind:value
      maxlength={ANSWER_MAX_TEXT_LENGTH}
      placeholder={
        guest ? m.form_guest_view_answer_placeholder() : m.form_view_answer_placeholder()
      }
      {disabled}
      inputClass="bg-cn-bg! rounded-2xl border-2 px-4 py-3 text-sm"
    />
  {:else if item.type === 'long_text'}
    <!-- The server's bound, told before the send (D2): a cover letter past it was an English 400. -->
    <textarea
      rows="4"
      class="border-cn-border text-text-main bg-cn-bg placeholder:text-text-placeholder w-full resize-y rounded-2xl border-2 px-4 py-3 text-sm transition-all outline-none disabled:opacity-50"
      bind:value
      maxlength={ANSWER_MAX_TEXT_LENGTH}
      aria-describedby={`count-${formId}-${item.id}`}
      placeholder={
        guest ? m.form_guest_view_answer_placeholder() : m.form_view_answer_placeholder()
      }
      {disabled}
    ></textarea>
    <p
      id={`count-${formId}-${item.id}`}
      class="mt-1 text-right text-xs {String(value ?? '').length >= ANSWER_MAX_TEXT_LENGTH
        ? 'text-red-err font-semibold'
        : 'text-text-muted'}"
    >
      {m.form_answer_char_count({
        count: String(value ?? '').length,
        max: ANSWER_MAX_TEXT_LENGTH,
      })}
    </p>
  {:else if perGuest && seatLabels}
    <div class="space-y-3" data-testid="guest-menu">
      {#each seatLabels as seatLabel, seat (seat)}
        <Picker
          value={Array.isArray(value) ? (value[seat] ?? '') : ''}
          options={dropdownOptions()}
          label={m.form_guest_menu_for({ name: seatLabel })}
          placeholder={m.form_view_select_placeholder()}
          {disabled}
          triggerClass="border-cn-border text-text-main bg-cn-bg focus-visible:border-accent-icon flex w-full items-center justify-between gap-2 rounded-2xl border-2 px-4 py-3 text-left text-sm transition-all outline-none focus-visible:shadow-[0_0_0_4px_rgba(250,204,21,0.12)] disabled:opacity-50"
          onValueChange={(v) => {
            const next = resizeGuestMenu(value, seatLabels.length);
            next[seat] = v;
            value = next;
          }}
        />
      {/each}
    </div>
  {:else if item.type === 'dropdown' || item.type === 'single'}
    <Picker
      value={value ?? ''}
      options={dropdownOptions()}
      label={item.label}
      placeholder={m.form_view_select_placeholder()}
      {disabled}
      triggerClass="border-cn-border text-text-main bg-cn-bg focus-visible:border-accent-icon flex w-full items-center justify-between gap-2 rounded-2xl border-2 px-4 py-3 text-left text-sm transition-all outline-none focus-visible:shadow-[0_0_0_4px_rgba(250,204,21,0.12)] disabled:opacity-50"
      onValueChange={(v) => (value = v)}
    />
  {:else if item.type === 'single_choice' || item.type === 'multiple_choice'}
    {const multiple = $derived(item.type === 'multiple_choice')}
    <div class="space-y-2">
      {#each orderedOptions as opt (opt.id)}
        {const selected = $derived(multiple ? (value ?? []).includes(opt.id) : value === opt.id)}
        <label
          class="flex cursor-pointer items-center gap-3 rounded-2xl border-2 px-4 py-3 transition-all select-none {selected
            ? 'border-accent-icon bg-accent/8'
            : 'border-cn-border hover:border-accent/60 bg-cn-bg'} {disabled || shut(opt)
            ? 'cursor-not-allowed opacity-60'
            : ''}"
        >
          {#if multiple}
            <input
              type="checkbox"
              value={opt.id}
              bind:group={value}
              class="accent-accent h-4 w-4 shrink-0 rounded"
              disabled={disabled || shut(opt)}
            />
          {:else}
            <input
              type="radio"
              name={`radio-${formId}-${item.id}`}
              value={opt.id}
              bind:group={value}
              class="accent-accent h-4 w-4 shrink-0"
              disabled={disabled || shut(opt)}
            />
          {/if}
          <span class="text-text-main flex-1 text-sm font-medium">{opt.label}</span>
          {@render optionBadge(opt)}
        </label>
      {/each}
    </div>
  {:else if item.type === 'linear_scale'}
    <div>
      <div class="text-text-muted mb-2 flex justify-between px-1 text-xs font-semibold">
        <span>{item.scale?.minLabel || item.scale?.min}</span>
        <span>{item.scale?.maxLabel || item.scale?.max}</span>
      </div>
      <div
        class="border-cn-border bg-cn-bg flex items-stretch gap-1 overflow-hidden rounded-2xl border-2"
      >
        {#each scaleValues as val (val)}
          <label
            class="flex flex-1 cursor-pointer flex-col items-center justify-center gap-1.5 py-3 transition-all select-none
 {value === val ? 'bg-accent/15' : 'hover:bg-cn-border/30'}
 {disabled ? 'cursor-not-allowed opacity-60' : ''}"
          >
            <input
              type="radio"
              name={`scale-${formId}-${item.id}`}
              value={val}
              bind:group={value}
              class="accent-accent h-4 w-4"
              {disabled}
            />
            <span class="text-text-muted text-xs font-bold">{val}</span>
          </label>
        {/each}
      </div>
    </div>
  {:else if item.type === 'matrix_single' || item.type === 'matrix_multiple'}
    <div class="border-cn-border overflow-x-auto rounded-2xl border-2">
      <table class="w-full border-separate border-spacing-0 text-sm">
        <thead>
          <tr class="bg-cn-border/20">
            <th class="sticky left-0 z-10 w-1/3 min-w-30 bg-(--cn-surface) p-3"></th>
            {#each item.options ?? [] as col (col.id)}
              <th class="text-text-muted min-w-20 px-3 py-3 text-center text-xs font-bold">
                {col.label}
              </th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each item.rows ?? [] as row, rowIndex (rowIndex)}
            <tr class="hover:bg-cn-border/10 transition-colors">
              <td
                class="text-text-main border-cn-border sticky left-0 z-10 border-t bg-(--cn-surface) px-3 py-3 text-sm font-medium"
              >
                {row}
              </td>
              {#each item.options ?? [] as col (col.id)}
                <td class="border-cn-border border-t py-3 text-center">
                  {#if item.type === 'matrix_single'}
                    <input
                      type="radio"
                      name={`matrix-${formId}-${item.id}-${rowIndex}`}
                      value={col.id}
                      bind:group={value[row]}
                      class="accent-accent h-4 w-4"
                      {disabled}
                    />
                  {:else}
                    <input
                      type="checkbox"
                      value={col.id}
                      bind:group={value[row]}
                      class="accent-accent h-4 w-4"
                      {disabled}
                    />
                  {/if}
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else if item.type === 'file'}
    <div class="space-y-2">
      {#if value}
        <div
          class="border-cn-border bg-cn-bg flex items-center gap-2 rounded-2xl border-2 px-4 py-3"
        >
          <Paperclip size={16} class="text-text-muted shrink-0" />
          <span class="text-text-main min-w-0 flex-1 truncate text-sm font-medium">
            {pickedName ?? m.form_answer_file()}
          </span>
          <Button
            variant="ghost"
            icon
            onclick={removeFile}
            disabled={disabled || uploading}
            aria-label={m.form_file_remove()}
            title={m.form_file_remove()}
          >
            <X size={14} />
          </Button>
        </div>
      {/if}
      <label
        {@attach fromAction(composerDropZone, () => ({
          onFiles: (files) => void takeFile(files[0]),
          onActiveChange: (v) => (dropActive = v),
          disabled: disabled || uploading,
        }))}
        class="border-cn-border hover:border-accent/60 bg-cn-bg text-text-main relative flex cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-3 text-sm font-semibold transition-all {disabled ||
        uploading
          ? 'cursor-not-allowed opacity-60'
          : ''}"
      >
        <input
          type="file"
          class="sr-only"
          accept={FORM_FILE_ACCEPT}
          disabled={disabled || uploading}
          onchange={onFilePicked}
        />
        {#if dropActive}
          <DropOverlay label={m.drop_overlay_file()} />
        {/if}
        <Upload size={16} />
        {#if upload}
          {upload.percent === null
            ? m.form_file_uploading()
            : m.form_file_uploading_percent({ percent: upload.percent })}
        {:else}
          {value ? m.form_file_replace() : m.form_file_choose()}
        {/if}
      </label>
      {#if upload}
        <Button variant="ghost" size="compact" onclick={cancelUpload}>
          {m.form_file_cancel()}
        </Button>
      {/if}
      <p class="text-text-muted text-xs">
        {fileHint ??
          (guest
            ? m.form_guest_file_hint_fill({ days: fileRetentionDays })
            : m.form_file_hint_fill({ days: fileRetentionDays }))}
      </p>
      {#if fileError}
        <p class="text-red-err text-xs font-medium" role="alert">{fileError}</p>
      {/if}
    </div>
  {:else}
    <div class="bg-accent/10 text-text-main border-accent/30 rounded-xl border p-3 text-xs">
      <!-- A type this build does not know (the coming product_grid): never an empty card. -->
      {guest ? m.form_guest_view_update_app_to_answer() : m.form_view_update_app_to_answer()}
    </div>
  {/if}

  {#if clearable}
    <div class="mt-2 text-xs">
      <Button
        variant="link"
        onclick={clearAnswer}
        data-testid="clear-answer"
        aria-label={m.form_clear_answer_aria({ label: item.label })}
      >
        {m.form_clear_answer()}
      </Button>
    </div>
  {/if}

  {#if
    otherPicked &&
    (item.type === 'single_choice' || item.type === 'multiple_choice' || item.type === 'dropdown')
  }
    <!-- What "Autre" means, in the person's words: optional, never blocks the send. -->
    <Input
      class="mt-2"
      bind:value={other}
      maxlength={ANSWER_MAX_TEXT_LENGTH}
      placeholder={guest ? m.form_guest_fill_other_placeholder() : m.form_fill_other_placeholder()}
      aria-label={(guest ? m.form_guest_fill_other_label : m.form_fill_other_label)({
        label: orderedOptions.find((opt) => opt.other)?.label ?? '',
      })}
      data-testid="choice-other"
      {disabled}
    />
  {/if}

  {#if
    item.allowComment &&
    (item.type === 'single_choice' || item.type === 'multiple_choice' || item.type === 'dropdown')
  }
    <textarea
      rows="2"
      class="border-cn-border text-text-main bg-cn-bg placeholder:text-text-placeholder mt-3 w-full resize-y rounded-2xl border-2 px-4 py-3 text-sm transition-all outline-none disabled:opacity-50"
      bind:value={comment}
      maxlength={ANSWER_MAX_TEXT_LENGTH}
      placeholder={m.form_fill_comment_label()}
      aria-label={m.form_fill_comment_label()}
      data-testid="choice-comment"
      {disabled}
    ></textarea>
  {/if}

  {#if error}
    <p role="alert" class="text-red-err mt-3 flex items-center gap-2 text-xs font-bold">
      <CircleAlert size={16} class="shrink-0" />{error}
    </p>
  {/if}
</div>
