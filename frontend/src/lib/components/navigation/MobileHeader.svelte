<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { fromAction } from 'svelte/attachments';
  import { resolve } from '$app/paths';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Plus } from '@lucide/svelte';
  import SearchLinkButton from './SearchLinkButton.svelte';
  import CanariBrand from './CanariBrand.svelte';
  import EcosystemLauncher from './EcosystemLauncher.svelte';
  import PostNotificationBell from './PostNotificationBell.svelte';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import { connection, connectionRingClass } from '$lib/stores/slowLink.svelte';
  import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
  import { m } from '$lib/paraglide/messages';
  import { guideAnchor } from '$lib/guidance/guideAnchors.svelte';
  import { phoneHeaderControls } from './phoneHeaderControls';
  import { topBarSurface } from '$lib/mobile/topBarSurface';
  import { Log } from '$lib/utils/Log';

  /** Glass or solid, decided once per platform (`topBarSurface.ts`); the status strip follows it in CSS. */
  const surface = topBarSurface();

  // While mounted, `app.css` folds the status strip INTO the header (one surface, `.phone-header`), so the
  // header owns the safe-area inset, and the section backdrop runs under both. An effect, not markup: the
  // shell above this component is the node that must change, and the effect flushes in the same task as
  // the mount, before the next paint, so no frame draws the old layout.
  $effect(() => {
    const root = document.documentElement;
    root.setAttribute('data-phone-header', '');
    // Only glass has anything to blur: content scrolls under the bar then (`--phone-top-bar-inset`, app.css).
    if (surface === 'glass') root.setAttribute('data-top-bar-overlay', '');
    Log.d('TOPBAR', { overlay: surface === 'glass' });
    return () => {
      root.removeAttribute('data-phone-header');
      root.removeAttribute('data-top-bar-overlay');
    };
  });

  /**
   * THE ICON SET COMES FROM ONE RULE (`phoneHeaderControls`, owner, 2026-12-09): the global bell,
   * launcher and avatar on every tab, plus the home feed's "+" and magnifier (the feed has no row of
   * its own for them). A new tab never edits this markup to get the global set.
   */
  const controls = $derived(phoneHeaderControls(page.url.pathname));
</script>

<!--
  THE PHONE'S APP HEADER (md:hidden): brand on the left, every control on the right.

  IT USED TO CENTRE THE BRAND WITH AN EMPTY BOX. A `w-[4.5rem]` spacer mirrored the actions group so
  the logo would sit in the middle, which means the header could hold exactly as many controls as
  that number had been guessed for - a third one would have pushed the brand off centre and needed
  the spacer retyped. Read on this phone on 2026-09-14, Facebook's own header is the other shape:
  wordmark hard left, actions hard right, and it takes three controls without arithmetic.

  THE `+` AND THE MAGNIFIER ARE WHY IT CHANGED. Publishing and searching were reachable only from
  the feed's own page heading, as a labelled button and a permanent 66 px field that cost two rows
  THERE. Here they cost no page height at all - which is the whole of what the feed reclaimed - and
  the `+` and the magnifier are drawn on the `/posts` area only. EVERY tab has the bell, the app
  launcher (`EcosystemLauncher`, the other student sites) and the avatar (`phoneHeaderControls`).

  THE BOX IS `.ui-icon-button`'S, NOT THIS FILE'S. The three controls used to type `h-11 w-11` each,
  which is the shared 44px touch box spelt out three times - and `iconButtonScale.test.ts` fails a
  button that declares a box under its own name, because a fourth size is how the last four got in.
  This header is `md:hidden`, so the class is only ever its 44px touch form here; the round corner,
  the ring and the hover tint stay local because those are this header's, not the scale's.

  BOTH ARE LINKS, NOT STORE WRITES. `/posts?compose=1` is a command the feed
  page obeys and then strips from the URL, and `/search` is the search page. A link needs no shared state between a header component
  and a page, and it is right-clickable, middle-clickable and reloadable because it is a real
  destination.

  THE MAGNIFIER IS DRAWN WITH THE `+`, ON `/posts` ONLY (owner, 2026-12-08, reversing the
  2026-11-26 "every tab"): the chat list has its own filter field again, so the global search is
  opened from the home page, one rule for the set
  (`docs/wiki/frontend/universal-search.md`).
-->
<header
  data-swipe-nav-ignore
  data-guide-chrome
  data-top-bar={surface}
  class="phone-header border-cn-border z-20 flex shrink-0 items-center justify-between border-b px-3 md:hidden {surface ===
  'glass'
    ? 'glass-surface'
    : ''}"
>
  <a
    href={resolve('/posts')}
    aria-label={m.nav_home_label()}
    class="tap-target @container flex min-w-0 flex-1 items-center"
  >
    <CanariBrand subtitle="" fitContainer />
  </a>

  <div class="flex shrink-0 items-center gap-1">
    {#if globalSession.isLoggedIn}
      {#each controls as control (control)}
        {#if control === 'compose'}
          <a
            href={resolve('/posts?compose=1')}
            use:guideAnchor={'posts.compose'}
            title={m.posts_publish_button()}
            aria-label={m.posts_publish_button()}
            class="ui-icon-button text-text-muted hover:text-text-main hover:bg-text-main/10 rounded-full"
          >
            <Plus size={24} strokeWidth={2.5} />
          </a>
        {:else if control === 'bell'}
          <PostNotificationBell />
        {:else if control === 'search'}
          <SearchLinkButton />
        {:else if control === 'launcher'}
          <EcosystemLauncher />
        {/if}
      {/each}
      {#if controls.includes('avatar') && globalSession.userId}
        <Button
          variant="bare"
          type="button"
          onclick={() => goto('/profile')}
          {@attach fromAction(guideAnchor, () => 'nav.profile')}
          title={connection.state === 'slow' ? m.slow_indicator_label() : m.nav_my_profile_title()}
          aria-label={m.nav_my_profile_label()}
          data-connection={connection.state ?? undefined}
          class="ui-icon-button rounded-full"
        >
          <!-- The connection ring hugs the photo, not the 44 px tap area around it: drawn on the button it
               floated a gap away from the avatar and read as a separate green circle (owner, 2026-11-13). -->
          <span
            class="inline-flex rounded-full ring-2 transition-[box-shadow] duration-200 {connectionRingClass(
              connection.state
            )}"
          >
            <Avatar userId={globalSession.userId} size="md" />
          </span>
        </Button>
      {/if}
    {/if}
  </div>
</header>
