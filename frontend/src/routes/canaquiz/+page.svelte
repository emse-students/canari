<script lang="ts">
  import { onMount } from 'svelte';
  import { Pencil, Play, Plus, Trash2 } from '@lucide/svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import {
    deleteQuiz,
    isCanaquizAvailable,
    listQuizzes,
    type QuizSummary,
  } from '$lib/canaquiz/api';

  let loading = $state(true);
  let available = $state(true);
  let failed = $state(false);
  let quizzes = $state<QuizSummary[]>([]);

  onMount(async () => {
    Log.d('CANAQUIZ', 'list page opened');
    try {
      available = await isCanaquizAvailable();
      if (available) quizzes = await listQuizzes();
    } catch (err) {
      Log.w('CANAQUIZ', `list failed: ${String(err)}`);
      failed = true;
    } finally {
      loading = false;
    }
  });

  async function remove(q: QuizSummary) {
    if (!(await showConfirm(m.canaquiz_delete_confirm({ title: q.title }), { danger: true }))) {
      return;
    }
    try {
      await deleteQuiz(q.id);
      quizzes = quizzes.filter((x) => x.id !== q.id);
    } catch (err) {
      Log.w('CANAQUIZ', `delete failed: ${String(err)}`);
      showToast(m.canaquiz_delete_error());
    }
  }
</script>

<PageContainer>
  <PageHeader title={m.canaquiz_title()} subtitle={m.canaquiz_subtitle()}>
    {#snippet actions()}
      {#if available}
        <Button href="/canaquiz/play" variant="soft">{m.canaquiz_game_play_title()}</Button>
        <Button href="/canaquiz/character" variant="soft">{m.canaquiz_char_entry()}</Button>
        <Button href="/canaquiz/new">
          <Plus size={16} />
          {m.canaquiz_new_button()}
        </Button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if loading}
    <p class="text-text-muted">...</p>
  {:else if failed}
    <p class="text-red-err" role="alert">{m.canaquiz_load_error()}</p>
  {:else if !available}
    <Card title={m.canaquiz_unavailable_title()}>
      <p class="text-text-muted">{m.canaquiz_unavailable_body()}</p>
    </Card>
  {:else if quizzes.length === 0}
    <Card title={m.canaquiz_empty_title()}>
      <p class="text-text-muted">{m.canaquiz_empty_body()}</p>
    </Card>
  {:else}
    <ul class="flex flex-col gap-3">
      {#each quizzes as q (q.id)}
        <li>
          <Card>
            <!-- A phone stacks the actions UNDER the title and meta (side by side they crushed the title to "Quiz ..."); from sm up they sit on the right. -->
            <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div class="min-w-0">
                <p class="truncate font-semibold">{q.title}</p>
                <p class="text-text-muted text-sm">
                  {q.questionCount === 1
                    ? m.canaquiz_question_count_one()
                    : m.canaquiz_question_count({ count: q.questionCount })}
                  {#if !q.associationId}
                    · {m.canaquiz_personal_badge()}
                  {/if}
                </p>
              </div>
              <div class="flex flex-wrap gap-2">
                <Button
                  href={`/canaquiz/${q.id}/launch?t=${encodeURIComponent(q.title)}`}
                  size="compact"
                >
                  <Play size={16} />
                  {m.canaquiz_game_launch_button()}
                </Button>
                <Button href={`/canaquiz/${q.id}/edit`} variant="soft" size="compact">
                  <Pencil size={16} />
                  {m.canaquiz_edit_button()}
                </Button>
                <Button
                  variant="danger-outline"
                  icon
                  size="compact"
                  aria-label={m.common_delete_button()}
                  onclick={() => remove(q)}
                >
                  <Trash2 size={16} />
                </Button>
              </div>
            </div>
          </Card>
        </li>
      {/each}
    </ul>
  {/if}
</PageContainer>
