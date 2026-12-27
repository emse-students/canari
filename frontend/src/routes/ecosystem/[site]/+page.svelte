<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import Button from '$lib/components/ui/Button.svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import { ECOSYSTEM_TAP_DEST_PARAM, ecosystemTapTarget } from '$lib/navigation/ecosystemTap';
  import { openEcosystemSite } from '$lib/navigation/openEcosystemSite';
  import { isTauriRuntime } from '$lib/utils/tauriRuntime';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE TAP ROUTE OF A SIBLING SITE (`/ecosystem/<site>?dest=<path>`): where the MiGallery "new
   * photos" push lands. The site and the path come from a link, so both are read through the
   * registry's allowlist ({@link ecosystemTapTarget}); anything else is sent to the notifications
   * list, where the notice's own row is. The opening itself is `openEcosystemSite`, the one opener.
   *
   * A native build opens the site the moment the page mounts (the tap IS the gesture, and the system
   * browser has no popup blocker). On the web a new tab opened outside a click is dropped by the
   * browser, so the page shows ONE button and the person's click opens it.
   */
  const target = $derived(
    ecosystemTapTarget(page.params.site, page.url.searchParams.get(ECOSYSTEM_TAP_DEST_PARAM))
  );
  const siteLabel = $derived(target?.site.label() ?? '');

  function open(): void {
    if (!target) return;
    Log.d('ecosystemTap.open', { site: target.site.id });
    openEcosystemSite(target.site.id, target.dest);
  }

  /** Leaves this page's history entry for the notifications list (replace: Back never returns here). */
  function leave(): void {
    void goto(resolve('/notifications'), { replaceState: true });
  }

  /**
   * The open this page already did, `site + dest`. The effect below re-runs when the target changes
   * under a mounted page (the same route with another `[site]` or `?dest=`), and must open each
   * target ONCE: a re-run for an unrelated reason finds the key and does nothing.
   */
  let openedKey: string | null = null;

  $effect(() => {
    if (!target) {
      Log.i('ecosystemTap', 'refused target - replacing this entry with the notifications list');
      leave();
      return;
    }
    if (!isTauriRuntime()) return;
    const key = `${target.site.id}${target.dest}`;
    if (openedKey === key) return;
    openedKey = key;
    Log.i('ecosystemTap', `native tap: opening ${target.site.id} at once`);
    open();
    // THE ENTRY MUST NOT OUTLIVE ITS OPEN: a Back onto a kept `/ecosystem/...` entry would mount the
    // page again and mint a second token. Replacing it with the notifications list (where the push's
    // row is) covers the Back from that page too: history then holds the page before the tap.
    leave();
  });
</script>

{#if target}
  <PageContainer>
    <div
      class="border-cn-border mx-auto max-w-md space-y-5 rounded-2xl border bg-(--cn-surface) p-8 text-center shadow-sm"
    >
      <img
        src={target.site.logo}
        alt=""
        width="64"
        height="64"
        class="mx-auto h-16 w-16 rounded-2xl"
      />
      <div>
        <h1 class="text-text-main text-xl font-bold">
          {m.ecosystem_tap_title({ site: siteLabel })}
        </h1>
        <p class="text-text-muted mt-1 text-sm">{m.ecosystem_tap_body({ site: siteLabel })}</p>
      </div>
      <Button onclick={open} class="w-full">{m.ecosystem_tap_open({ site: siteLabel })}</Button>
      <a
        href={resolve('/notifications')}
        class="text-text-muted hover:text-text-main block text-xs"
      >
        {m.ecosystem_tap_back()}
      </a>
    </div>
  </PageContainer>
{/if}
