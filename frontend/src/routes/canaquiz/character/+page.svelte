<script lang="ts">
  import { onMount } from 'svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import CanaCharacterPicker from '$lib/components/canaquiz/CanaCharacterPicker.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { isCanaquizAvailable } from '$lib/canaquiz/api';
  import { characterPageState, type CharacterPageState } from '$lib/canaquiz/character';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';

  let state = $state<CharacterPageState | 'loading'>('loading');

  async function load() {
    state = 'loading';
    state = await characterPageState(isCanaquizAvailable);
  }

  onMount(() => {
    Log.d('CANAQUIZ', 'character page opened');
    void load();
  });
</script>

<PageContainer>
  <PageHeader
    title={m.canaquiz_char_title()}
    subtitle={m.canaquiz_char_intro()}
    backHref="/canaquiz"
    backLabel={m.canaquiz_back_to_list()}
  />
  {#if state === 'loading'}
    <p class="text-text-muted">...</p>
  {:else if state === 'failed'}
    <p class="text-red-err" role="alert">{m.canaquiz_char_availability_error()}</p>
    <Button variant="soft" onclick={load}>{m.canaquiz_char_retry()}</Button>
  {:else if state === 'unavailable'}
    <Card title={m.canaquiz_unavailable_title()}>
      <p class="text-text-muted">{m.canaquiz_unavailable_body()}</p>
    </Card>
  {:else}
    <CanaCharacterPicker />
  {/if}
</PageContainer>
