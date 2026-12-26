<script lang="ts">
  import { untrack } from 'svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { REVIEW_NOTE_MAX, reviewSubmission, type ReviewStatus } from '$lib/forms/api';
  import { reviewStatusOf, reviewStatusOptions } from '$lib/forms/answerReview';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  /**
   * A MANAGER'S REVIEW OF ONE ANSWER (G-REVIEW): a status and a private note, drawn in the answer's
   * panel of the responses table. The server is the only judge (`answer-review.ts`: managers only,
   * never an anonymous form); this only asks and reports. A status saves as soon as it is picked, the
   * note on its own button, so typing never writes.
   */
  interface Props {
    formId: string;
    submissionId: string;
    status: ReviewStatus | null;
    note: string | null;
    /** Called with the review the server stored, so the table's pill follows. */
    onSaved: (review: { status: ReviewStatus | null; note: string | null }) => void;
  }

  let { formId, submissionId, status, note, onSaved }: Props = $props();

  // An editable copy seeded ONCE from the stored note: the table keys this component by submission, and a
  // later `note` prop (the saved value echoed back) must never overwrite what the manager is typing.
  let draft = $state(untrack(() => note ?? ''));
  let saving = $state(false);

  async function save(patch: { status?: ReviewStatus | null; note?: string | null }) {
    Log.d('AnswerReview', `saving the review of ${submissionId.slice(0, 8)}`);
    saving = true;
    try {
      const stored = await reviewSubmission(formId, submissionId, patch);
      draft = stored.reviewNote ?? '';
      onSaved({ status: stored.reviewStatus, note: stored.reviewNote });
      showToast(m.form_review_saved());
    } catch (e) {
      Log.d('AnswerReview', `the review could not be saved: ${String(e)}`);
      showToast(m.form_review_error());
    } finally {
      saving = false;
    }
  }
</script>

<section class="border-cn-border/60 mt-3 space-y-2 border-t pt-3" data-testid="answer-review">
  <h4 class="text-text-muted text-2xs font-semibold">{m.form_review_title()}</h4>
  <Select
    accessibleName={m.form_review_status_label()}
    value={status ?? ''}
    options={reviewStatusOptions()}
    disabled={saving}
    onValueChange={(value) => void save({ status: reviewStatusOf(value) })}
  />
  <Textarea
    label={m.form_review_note_label()}
    rows={2}
    maxlength={REVIEW_NOTE_MAX}
    bind:value={draft}
    disabled={saving}
    data-testid="answer-review-note"
  />
  <p class="text-text-muted text-2xs">{m.form_review_note_hint()}</p>
  <Button
    variant="secondary"
    size="compact"
    disabled={saving || draft.trim() === (note ?? '')}
    onclick={() => void save({ note: draft })}
  >
    {m.form_review_note_save()}
  </Button>
</section>
