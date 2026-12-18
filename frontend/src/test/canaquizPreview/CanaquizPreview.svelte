<script lang="ts">
  import { page } from '$app/state';
  import PhoneScreen from '$lib/components/canaquiz/game/PhoneScreen.svelte';
  import ProjectorScreen from '$lib/components/canaquiz/game/ProjectorScreen.svelte';
  import JoinFlow from '$lib/components/canaquiz/game/JoinFlow.svelte';
  import { DEFAULT_CHARACTER } from '$lib/canaquiz/character';
  import { Log } from '$lib/utils/Log';
  import { fixture } from './fixtures';

  /** `?screen=` picks the fixture, `?view=phone|host|join`, `?theme=dark`. Dev only, still frames. */
  const screen = $derived(page.url.searchParams.get('screen') ?? 'lobby');
  const view = $derived(page.url.searchParams.get('view') ?? 'host');
  const game = $derived(fixture(screen));
  /** `?back=1`: the arrow a signed-in member gets (a guest on `/q` has none). */
  const backHref = $derived(page.url.searchParams.get('back') ? '/canaquiz' : undefined);
  // Keep the fixture's clock frozen: the screens age `serverNow` by the time since this stamp.
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 40);
    return () => clearInterval(id);
  });

  // The same QR the host page draws, so the lobby is compared with its card filled.
  let qrSvg = $state('');
  $effect(() => {
    void import('qrcode').then(
      (qr) =>
        qr
          .toString('https://canari.example/q?code=K7M2QX', { type: 'svg', margin: 0 })
          .then((svg) => (qrSvg = svg)),
      (err) => Log.w('CANAQUIZ', 'preview QR could not be drawn', err)
    );
  });

  $effect(() => {
    document.documentElement.dataset.theme =
      page.url.searchParams.get('theme') === 'dark' ? 'dark' : 'light';
  });
</script>

{#if view === 'join'}
  <JoinFlow initialCode="K7M2QX" onJoin={async () => {}} {backHref} />
{:else if view === 'phone'}
  <PhoneScreen
    {game}
    character={{ ...DEFAULT_CHARACTER }}
    fetchedAt={now}
    onAnswer={() => {}}
    {backHref}
    still
  />
{:else}
  <div class="host">
    <div class="stage">
      <ProjectorScreen
        {game}
        quizTitle="Culture générale"
        fetchedAt={now}
        joinHost="canari.example"
        {qrSvg}
        onRemove={() => {}}
        still
      />
    </div>
  </div>
{/if}

<style>
  /* The same frame as the host page: the desk colour, the 16:9 box letterboxed into the viewport. */
  .host {
    min-height: 100dvh;
    background: var(--cq-desk);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0.8rem;
  }
  .stage {
    width: min(100%, calc((100dvh - 1.6rem) * 16 / 9));
  }
</style>
