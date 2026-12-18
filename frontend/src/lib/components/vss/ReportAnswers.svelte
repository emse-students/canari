<script lang="ts">
  import { answerText, commentText, otherText } from '$lib/forms/answerText';
  import type { Selections } from '$lib/forms/fillAnswers';
  import { questionItemsOf } from '$lib/forms/formBlocks';
  import type { SchemeDocument } from '$lib/vss/document';

  /** A report as it was filed, under the questions of its day: the answered ones, in order. */
  interface Props {
    document: SchemeDocument;
    answers: Selections;
  }

  let { document, answers }: Props = $props();

  const lines = $derived(
    questionItemsOf(document.questions)
      .map((item) => ({
        id: item.id,
        label: item.label,
        text: answerText(answers[item.id], item, undefined, null, otherText(answers, item.id)),
        comment: commentText(answers, item.id),
      }))
      .filter(({ text, comment }) => text || comment)
  );
</script>

<dl class="space-y-4">
  {#each lines as line (line.id)}
    <div>
      <dt class="text-text-muted text-sm font-semibold">{line.label}</dt>
      <dd class="text-text-main mt-1 text-sm break-words whitespace-pre-wrap">{line.text}</dd>
      {#if line.comment}
        <dd class="text-text-main mt-1 text-sm break-words whitespace-pre-wrap">{line.comment}</dd>
      {/if}
    </div>
  {/each}
</dl>
