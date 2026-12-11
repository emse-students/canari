<script lang="ts">
  import { onMount } from 'svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import CanaCharacterPicker from '$lib/components/canaquiz/CanaCharacterPicker.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import { isCanaquizAvailable } from '$lib/canaquiz/api';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  let ready = $state(false);
  let available = $state(true);

  onMount(async () => {
    Log.d('CANAQUIZ', 'character page opened');
    try {
      available = await isCanaquizAvailable();
      if (!available) Log.d('CANAQUIZ', 'feature switched off on this estate, picker not drawn');
    } catch (err) {
      // The picker only talks to the profile service; an unreachable quiz service must not hide it.
      Log.w('CANAQUIZ', `availability unknown, picker drawn: ${String(err)}`);
    } finally {
      ready = true;
    }
  });
</script>

<PageContainer>
  <PageHeader
    title={m.canaquiz_char_title()}
    subtitle={m.canaquiz_char_intro()}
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
    <CanaCharacterPicker />
  {/if}
</PageContainer>
