<script lang="ts">
  import { page } from '$app/state';
  import PhoneScreen from '$lib/components/canaquiz/game/PhoneScreen.svelte';
  import ProjectorScreen from '$lib/components/canaquiz/game/ProjectorScreen.svelte';
  import JoinFlow from '$lib/components/canaquiz/game/JoinFlow.svelte';
  import { DEFAULT_CHARACTER } from '$lib/canaquiz/character';
  import { fixture } from './fixtures';

  /** `?screen=` picks the fixture, `?view=phone|host|join`, `?theme=dark`. Dev only, still frames. */
  const screen = $derived(page.url.searchParams.get('screen') ?? 'lobby');
  const view = $derived(page.url.searchParams.get('view') ?? 'host');
  const game = $derived(fixture(screen));
  // Keep the fixture's clock frozen: the screens age `serverNow` by the time since this stamp.
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 40);
    return () => clearInterval(id);
  });

  $effect(() => {
    document.documentElement.dataset.theme =
      page.url.searchParams.get('theme') === 'dark' ? 'dark' : 'light';
  });
</script>

{#if view === 'join'}
  <JoinFlow initialCode="K7M2QX" onJoin={async () => {}} />
{:else if view === 'phone'}
  <PhoneScreen
    {game}
    character={{ ...DEFAULT_CHARACTER }}
    fetchedAt={now}
    onAnswer={() => {}}
    still
  />
{:else}
  <div style="width:min(100vw, 177vh);aspect-ratio:16/9;margin:0 auto">
    <ProjectorScreen
      {game}
      quizTitle="Culture generale"
      fetchedAt={now}
      joinHost="canari.example"
      still
    />
  </div>
{/if}
