<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import QuizEditor from '$lib/components/canaquiz/QuizEditor.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import { getQuiz, isCanaquizAvailable, type QuizDetail } from '$lib/canaquiz/api';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  let quiz = $state<QuizDetail | null>(null);
  let failed = $state(false);
  let available = $state(true);

  onMount(async () => {
    Log.d('CANAQUIZ', 'edit quiz page opened');
    try {
      available = await isCanaquizAvailable();
      if (!available) {
        Log.d('CANAQUIZ', 'feature switched off on this estate, editor not drawn');
        return;
      }
      quiz = await getQuiz(page.params.id ?? '');
    } catch (err) {
      Log.w('CANAQUIZ', `quiz load failed: ${String(err)}`);
      failed = true;
    }
  });
</script>

<PageContainer>
  <PageHeader
    title={m.canaquiz_editor_edit_title()}
    backHref="/canaquiz"
    backLabel={m.canaquiz_back_to_list()}
  />
  {#if failed}
    <p class="text-red-err" role="alert">{m.canaquiz_load_error()}</p>
  {:else if !available}
    <Card title={m.canaquiz_unavailable_title()}>
      <p class="text-text-muted">{m.canaquiz_unavailable_body()}</p>
    </Card>
  {:else if quiz}
    <QuizEditor {quiz} />
  {/if}
</PageContainer>
