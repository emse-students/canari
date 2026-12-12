<script lang="ts">
  import { onMount } from 'svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import QuizEditor from '$lib/components/canaquiz/QuizEditor.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import { isCanaquizAvailable } from '$lib/canaquiz/api';
  import { listMyAssociations } from '$lib/associations/api';
  import { formManagedAssociations } from '$lib/associations/requestedAssociation';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  let associations = $state<{ id: string; name: string }[]>([]);
  let ready = $state(false);
  let available = $state(true);

  onMount(async () => {
    Log.d('CANAQUIZ', 'new quiz page opened');
    try {
      available = await isCanaquizAvailable();
      if (!available) {
        Log.d('CANAQUIZ', 'feature switched off on this estate, editor not drawn');
        return;
      }
      associations = formManagedAssociations(await listMyAssociations());
    } catch (err) {
      // A quiz can still be personal: the picker is simply not offered.
      Log.w('CANAQUIZ', `associations unavailable: ${String(err)}`);
    } finally {
      ready = true;
    }
  });
</script>

<PageContainer>
  <PageHeader
    title={m.canaquiz_editor_new_title()}
    backHref="/canaquiz"
    backLabel={m.canaquiz_back_to_list()}
  />
  {#if !ready}
    <p class="text-text-muted">...</p>
  {:else if !available}
    <Card title={m.canaquiz_unavailable_title()}>
      <p class="text-text-muted">{m.canaquiz_unavailable_body()}</p>
    </Card>
  {:else}
    <QuizEditor {associations} />
  {/if}
</PageContainer>
