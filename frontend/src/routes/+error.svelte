<script lang="ts">
  /**
   * WHAT A FAILED PAGE SHOWS - a load that failed, an address with no route, AND (since SvelteKit 3)
   * a page that threw while it rendered: Kit wraps every route node in its own boundary armed with
   * this file, closer to the page than the root layout, so this is the only crash screen there is.
   * The report itself is `handleClientError`'s (`hooks.client.ts`), which Kit calls before this draws.
   *
   * A 5xx offers the RETRY the layout's boundary used to: navigating to the same address again is
   * what makes Kit reset a failed boundary (`navigate` drains its resetters), and `refreshAll`
   * re-runs the loads, so it retries a failed load and a crashed render alike. The way out is the
   * home page, never `/login`: the reader is usually signed in, and the root layout's guard is what
   * sends a signed-out one to sign in.
   */
  import { onMount } from 'svelte';
  import { SearchX, TriangleAlert } from '@lucide/svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { appPathFromPathname, internalPath } from '$lib/utils/internalPath';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import { recoverFromChunkFailure } from '$lib/utils/chunkTransport';

  const failed = $derived(page.status >= 500);
  /**
   * THE LOCALIZED LINE FOR A STATUS - `page.error.message` is Kit's English status text ("Not Found")
   * and was printed raw under a French button. A 5xx has its own copy, a 404 its own, anything else the
   * generic one; the raw message is never shown.
   */
  const message = $derived(
    failed
      ? m.layout_error_boundary_message()
      : page.status === 404
        ? m.error_not_found_message()
        : m.error_unexpected_message()
  );

  function retry() {
    const here = appPathFromPathname(page.url.pathname) + page.url.search + page.url.hash;
    Log.d('error-page', `retry on ${page.route.id ?? '?'}`);
    void goto(resolve(internalPath(here)), { replace: true, refreshAll: true });
  }

  /**
   * A route's code that failed to load on the served build is a transport failure: retried ONCE on its
   * own, guarded by durable state (`chunkTransport`). The record is typed at the throw, never read
   * from the error's text.
   */
  onMount(() => {
    if (!failed) return;
    const storage = (() => {
      try {
        return window.sessionStorage;
      } catch {
        return null;
      }
    })();
    const controller = new AbortController();
    void recoverFromChunkFailure(storage, retry, controller.signal);
    // The probe and the wait end with the page.
    return () => controller.abort();
  });

  function home() {
    Log.d('error-page', `home from ${page.route.id ?? '?'} (status ${page.status})`);
    void goto(resolve('/posts'), { replace: true });
  }
</script>

<main class="flex h-full flex-col items-center justify-center p-6 text-center">
  <EmptyState
    layout="inline"
    titleLevel="h1"
    tone="error"
    icon={failed ? TriangleAlert : SearchX}
    title={String(page.status)}
    description={message}
  >
    <div class="flex gap-3">
      {#if failed}
        <Button onclick={retry}>{m.common_retry_button()}</Button>
      {/if}
      <Button variant={failed ? 'secondary' : 'primary'} onclick={home}>
        {m.error_back_home()}
      </Button>
    </div>
  </EmptyState>
</main>
