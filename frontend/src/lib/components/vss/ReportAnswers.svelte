<script lang="ts">
  import { onMount } from 'svelte';
  import { Paperclip } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { answerText, commentText, otherText } from '$lib/forms/answerText';
  import type { Selections } from '$lib/forms/fillAnswers';
  import { questionItemsOf } from '$lib/forms/formBlocks';
  import { m } from '$lib/paraglide/messages';
  import { downloadDecryptedFile } from '$lib/utils/fileDownload';
  import { Log } from '$lib/utils/Log';
  import {
    isAttachmentRef,
    openAttachment,
    savedName,
    type AttachmentRef,
    type ChunkSource,
  } from '$lib/vss/attachments';
  import type { SchemeDocument } from '$lib/vss/document';
  import { VssError } from '$lib/vss/engine';
  import { failureMessage } from '$lib/vss/wording';

  /**
   * A report as it was filed, under the questions of its day: the answered ones, in order. A file is
   * listed by the name its report gives and opened from `source`, decrypted on this device. With
   * `resume` (the depositor's page), a file not whole on the server can be picked again to finish it.
   */
  interface Props {
    document: SchemeDocument;
    answers: Selections;
    source?: ChunkSource;
    resume?: (file: AttachmentRef, picked: File) => Promise<void>;
  }

  let { document, answers, source, resume }: Props = $props();

  const lines = $derived(
    questionItemsOf(document.questions)
      .map((item) => {
        const answer = answers[item.id];
        const file = item.type === 'file' && isAttachmentRef(answer) ? answer : null;
        return {
          id: item.id,
          label: item.label,
          file,
          // A file answer this build cannot read says nothing rather than a staged id or a key.
          text:
            item.type === 'file'
              ? ''
              : answerText(answer, item, undefined, null, otherText(answers, item.id)),
          comment: commentText(answers, item.id),
        };
      })
      .filter(({ text, comment, file }) => text || comment || file)
  );

  /** The files whose chunks are all on the server, by id; null until the server answered. */
  let whole = $state<Set<string> | null>(null);
  let opening = $state<string | null>(null);
  let problems = $state<Record<string, string>>({});
  /** The files this page finished sending. */
  let finished = $state<string[]>([]);

  function list(): void {
    if (!source || !lines.some((line) => line.file)) return;
    source
      .held()
      .then((held) => {
        whole = new Set(held.filter((f) => f.held.length === f.count).map((f) => f.blob));
      })
      .catch((e: unknown) => Log.d('VSS', 'the files of the report were not listed', e));
  }

  onMount(list);

  /** Sends what the server lacks of `file`, from the same file picked again. */
  async function finish(file: AttachmentRef, input: HTMLInputElement): Promise<void> {
    const picked = input.files?.[0];
    input.value = '';
    if (!resume || !picked) return;
    opening = file.id;
    problems = { ...problems, [file.id]: '' };
    try {
      await resume(file, picked);
      finished = [...finished, file.id];
      list();
    } catch (e) {
      Log.d('VSS', 'a file of the report was not finished', e);
      problems = { ...problems, [file.id]: failureMessage(e) };
    } finally {
      opening = null;
    }
  }

  async function open(file: AttachmentRef, position: number): Promise<void> {
    if (!source) return;
    opening = file.id;
    problems = { ...problems, [file.id]: '' };
    try {
      await downloadDecryptedFile(await openAttachment(file, source), savedName(file, position));
    } catch (e) {
      Log.d('VSS', 'a file of the report was not opened', e);
      const broken = e instanceof VssError && e.code === 'attachment-broken';
      problems = {
        ...problems,
        [file.id]: broken ? m.vss_attachment_broken() : m.vss_attachment_failed(),
      };
    } finally {
      opening = null;
    }
  }
</script>

{#if source && lines.some((line) => line.file)}
  <p class="text-text-muted mb-3 text-xs" role="note">{m.vss_attachment_saved_hint()}</p>
{/if}
<dl class="space-y-4">
  {#each lines as line, position (line.id)}
    <div>
      <dt class="text-text-muted text-sm font-semibold">{line.label}</dt>
      {#if line.file}
        {@const file = line.file}
        <dd class="text-text-main mt-1 flex items-center gap-2 text-sm">
          <Paperclip size={16} class="text-text-muted shrink-0" />
          <span class="min-w-0 flex-1 truncate">{file.name}</span>
          {#if source && whole?.has(file.id) !== false}
            <Button
              variant="secondary"
              size="compact"
              disabled={opening !== null || whole === null}
              onclick={() => void open(file, position + 1)}
            >
              {m.vss_attachment_open()}
            </Button>
          {/if}
        </dd>
        {#if whole !== null && !whole.has(file.id)}
          <dd class="text-text-muted mt-1 text-xs">{m.vss_attachment_missing()}</dd>
          {#if resume}
            <dd class="mt-1">
              <label
                class="text-cn-dark cursor-pointer text-sm font-semibold underline"
                aria-disabled={opening !== null}
              >
                {m.vss_attachment_resume()}
                <input
                  type="file"
                  class="sr-only"
                  disabled={opening !== null}
                  onchange={(e) => void finish(file, e.currentTarget)}
                />
              </label>
            </dd>
          {/if}
        {:else if finished.includes(file.id)}
          <dd class="text-text-muted mt-1 text-xs" role="status">{m.vss_attachment_resumed()}</dd>
        {/if}
        {#if problems[file.id]}
          <dd class="text-red-err mt-1 text-xs" role="alert">{problems[file.id]}</dd>
        {/if}
      {:else}
        <dd class="text-text-main mt-1 text-sm break-words whitespace-pre-wrap">{line.text}</dd>
      {/if}
      {#if line.comment}
        <dd class="text-text-main mt-1 text-sm break-words whitespace-pre-wrap">{line.comment}</dd>
      {/if}
    </div>
  {/each}
</dl>
