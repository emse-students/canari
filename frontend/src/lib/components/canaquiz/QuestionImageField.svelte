<script lang="ts">
  import { ImagePlus, Trash2 } from '@lucide/svelte';
  import { associationLogoSrc } from '$lib/associations/api';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import { questionImageUploadError, QUESTION_IMAGE_ACCEPT } from '$lib/forms/questionImage';
  import { MAX_IMAGE_ALT_LENGTH } from '$lib/canaquiz/limits';
  import { uploadQuizImage } from '$lib/canaquiz/api';
  import { Log } from '$lib/utils/Log';

  /**
   * The picture of ONE quiz question: pick (no crop - the whole picture is shown to the players, a
   * plan or a map is often what the question asks about), replace, remove, and a text alternative.
   * The file is uploaded at once as a public asset owned by the author (`uploadQuizImage`); the
   * question only stores its URL, and the quiz save claims it. `quizId` is null on the create page.
   * The same field serves an ANSWER's picture (`withAlt` false, `compact`): one image per answer.
   */
  let {
    quizId,
    imageUrl = '',
    imageAlt = '',
    withAlt = true,
    compact = false,
    previewAlt,
    onChange,
    onBusyChange,
  }: {
    quizId: string | null;
    imageUrl?: string;
    imageAlt?: string;
    /** False for an answer's picture: its text is its alternative, so no alternative field. */
    withAlt?: boolean;
    /** A smaller preview, for an answer row. */
    compact?: boolean;
    /** The preview's own alt text (an answer's: its text); defaults to the generic one. */
    previewAlt?: string;
    /** The question's new picture and alternative; an empty URL means none. */
    onChange: (imageUrl: string, imageAlt: string) => void;
    onBusyChange?: (busy: boolean) => void;
  } = $props();

  let uploading = $state(false);
  let error = $state<string | null>(null);
  let input: HTMLInputElement | undefined = $state();
  const src = $derived(associationLogoSrc(imageUrl));

  async function onPicked(event: Event & { currentTarget: HTMLInputElement }) {
    const el = event.currentTarget;
    const file = el.files?.[0];
    // Cleared at once, so picking the same file again after a refusal fires `change` again.
    el.value = '';
    if (!file || uploading) return;
    uploading = true;
    onBusyChange?.(true);
    error = null;
    try {
      onChange((await uploadQuizImage(quizId, file)).imageUrl, '');
      Log.d('CANAQUIZ', 'question image uploaded');
    } catch (err) {
      Log.w('CANAQUIZ', `question image upload failed: ${String(err)}`);
      error = questionImageUploadError(err);
    } finally {
      uploading = false;
      onBusyChange?.(false);
    }
  }

  function remove() {
    Log.d('CANAQUIZ', 'question image removed from the draft');
    onChange('', '');
    error = null;
  }
</script>

<div class="flex flex-col gap-2" data-testid="canaquiz-image-field">
  {#if src}
    <img
      {src}
      alt={previewAlt || m.canaquiz_image_preview_alt()}
      class="border-cn-border/60 {compact
        ? 'max-h-24'
        : 'max-h-48'} w-auto max-w-full self-start rounded-lg border object-contain"
    />
    {#if withAlt}
      <Input
        value={imageAlt}
        oninput={(e: Event) => onChange(imageUrl, (e.currentTarget as HTMLInputElement).value)}
        maxlength={MAX_IMAGE_ALT_LENGTH}
        label={m.canaquiz_image_alt_label()}
        placeholder={m.canaquiz_image_alt_placeholder()}
      />
    {/if}
  {/if}
  <div class="flex flex-wrap items-center gap-2">
    <input
      bind:this={input}
      type="file"
      accept={QUESTION_IMAGE_ACCEPT}
      class="sr-only"
      tabindex="-1"
      aria-hidden="true"
      onchange={onPicked}
    />
    <Button variant="secondary" size="compact" disabled={uploading} onclick={() => input?.click()}>
      <ImagePlus size={16} />
      {uploading
        ? m.canaquiz_image_uploading()
        : src
          ? m.canaquiz_image_replace()
          : m.canaquiz_image_add()}
    </Button>
    {#if src}
      <Button
        variant="danger-outline"
        size="compact"
        disabled={uploading}
        aria-label={m.canaquiz_image_remove()}
        onclick={remove}
      >
        <Trash2 size={16} />
        {m.canaquiz_image_remove()}
      </Button>
    {/if}
  </div>
  {#if error}<p class="text-red-err text-sm" role="alert">{error}</p>{/if}
</div>
