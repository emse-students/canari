<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { Ellipsis, SlidersHorizontal } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import FloatingSurface from '$lib/components/ui/FloatingSurface.svelte';
  import MenuList from '$lib/components/ui/MenuList.svelte';
  import { OverflowMenuState } from '$lib/components/ui/overflowMenuState.svelte';
  import type { MenuListSection } from '$lib/components/ui/menuList';
  import { gotoAppPath } from '$lib/navigation/gotoAppPath';
  import { railVisibleCount } from '$lib/navigation/railFit';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import { afterNavigate } from '$app/navigation';
  import { preloadRouteOnView } from '$lib/actions/preloadRouteOnView';
  import { guideAnchor } from '$lib/guidance/guideAnchors.svelte';
  import {
    desktopNavPlaces,
    railActivePlaceId,
    resolveActivePlaceId,
  } from '$lib/navigation/places';
  import { mailTabVisible, watchMailTab } from '$lib/mail/mailClient.svelte';
  import { timetableTabVisible, watchTimetableTab } from '$lib/timetable/timetableStore.svelte';
  import { PLACE_ICONS } from '$lib/navigation/placeIcons';
  import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
  import { placeBadge, placeBadgeLabel } from '$lib/navigation/placeBadge.svelte';
  import { aggregateBadges, type PlaceBadge } from '$lib/navigation/placeSeenState';
  import { page } from '$app/state';
  import { fade } from 'svelte/transition';
  import { onMount } from 'svelte';
  import { acquireUnreadPoll } from '$lib/notifications/unreadPoll';

  const pathname = $derived(page.url.pathname);
  // Shop, forms and bookings live in the Menu: they are not rail places, so the Menu is lit there.
  const activePlaceId = $derived(railActivePlaceId(resolveActivePlaceId(pathname)));

  const SETTINGS_KEY = 'settings';
  let isExpanded = $state(false);
  let isHovering = false; // Tracks whether the cursor is physically over the sidebar.
  let expandTimer: ReturnType<typeof setTimeout>;

  function getIcon(icon: keyof typeof PLACE_ICONS) {
    return PLACE_ICONS[icon];
  }

  // Hover intent: short delay before expanding to avoid accidental opens when the cursor crosses the bar.
  function handleMouseEnter() {
    isHovering = true;
    expandTimer = setTimeout(() => {
      isExpanded = true;
    }, 150);
  }

  function handleMouseLeave() {
    isHovering = false;
    clearTimeout(expandTimer);
    // The "Plus" menu is portalled out of the rail: moving onto it leaves the rail, which must
    // stay open under it until the menu closes (`closeMore` then folds it).
    if (moreMenu.open) return;
    isExpanded = false;
  }

  afterNavigate(({ shallow, type }) => {
    // A SHALLOW navigation (SvelteKit 3 runs the lifecycle hooks for them too) is a tab or query
    // change on the same page: not a page the hook is about.
    if (shallow && type === 'goto') return;
    // Collapse the sidebar after navigation only when the cursor has left it.
    if (!isHovering) {
      isExpanded = false;
    }
  });

  // The rail's Notifications badge reads this store and no other desktop surface loads it (the phone
  // bell shares it, `acquireUnreadPoll`: ONE interval for both): the Menu page used to load it.
  onMount(() => {
    return acquireUnreadPoll();
  });

  // The Mail place is drawn while its gate is open (D10, D12), like the bottom bar's tab.
  watchMailTab();
  watchTimetableTab();
  const sidebarPlaces = $derived(
    desktopNavPlaces({ mail: mailTabVisible(), timetable: timetableTabVisible() })
  );

  // OVERFLOW (owner, 2026-12-09): the entries that do not fit the rail's height go into a "Plus"
  // menu, in the same order. The entries are the places and, when signed in, Settings as the LAST
  // one: it stays pinned at the bottom while everything fits and is the first pushed into "Plus"
  // otherwise, so every destination stays reachable. The room is measured by a ResizeObserver on
  // the list (no timer), the item height from a rendered button, so zoom and window height are
  // both honoured. `null` = not measured yet, which is not the same as no room (0).
  let navEl = $state<HTMLElement | null>(null);
  let availableHeight = $state<number | null>(null);
  let itemHeight = $state(0);
  let gap = $state(0);
  const moreMenu = new OverflowMenuState();
  const settingsActive = $derived(pathname.startsWith('/settings'));

  function measure() {
    if (!navEl) return;
    const cs = getComputedStyle(navEl);
    const room =
      navEl.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    gap = parseFloat(cs.rowGap) || 0;
    const item = navEl.querySelector<HTMLElement>(
      '[data-app-place], [data-nav-settings], [data-nav-more]'
    );
    // Kept when no button is drawn (zero entries visible): the last measure stays true.
    if (item && item.offsetHeight > 0) itemHeight = item.offsetHeight;
    availableHeight = room;
  }

  $effect(() => {
    if (!navEl || typeof ResizeObserver === 'undefined') return;
    const el = navEl;
    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  });

  const entryCount = $derived(sidebarPlaces.length + (globalSession.isLoggedIn ? 1 : 0));
  const visibleCount = $derived(
    railVisibleCount({ total: entryCount, available: availableHeight, itemHeight, gap })
  );
  // Logged only when the count changes: a derived does not re-run its readers for an equal value.
  $effect(() => {
    Log.d('AppSidebar', `rail draws ${visibleCount} of ${entryCount} entries`);
  });
  const railPlaces = $derived(sidebarPlaces.slice(0, visibleCount));
  const morePlaces = $derived(sidebarPlaces.slice(visibleCount));
  const settingsShown = $derived(globalSession.isLoggedIn && visibleCount >= entryCount);
  const settingsInMore = $derived(globalSession.isLoggedIn && !settingsShown);
  const moreVisible = $derived(visibleCount < entryCount);
  // Visual only: the Plus button is a menu trigger, not a page, so it is never aria-current.
  const moreActive = $derived(
    morePlaces.some((p) => p.id === activePlaceId) || (settingsInMore && settingsActive)
  );
  // A place pushed into Plus keeps its badge: each row shows its own, and the button shows them all.
  const moreBadges = $derived(
    morePlaces.map((p) => ({ place: p, badge: placeBadge(p.id, p.id === activePlaceId) }))
  );
  const moreBadge = $derived(aggregateBadges(moreBadges.map((b) => b.badge)));
  const moreBadgeLabel = $derived(
    [
      m.nav_more_label(),
      ...moreBadges
        .filter((b) => b.badge.kind !== 'none')
        .map((b) => placeBadgeLabel(b.place.id, b.badge)),
    ].join(', ')
  );
  const moreSections = $derived<MenuListSection[]>([
    {
      items: [
        ...moreBadges.map(({ place: p, badge }) => ({
          key: p.id,
          label: p.label(),
          Icon: PLACE_ICONS[p.icon],
          selected: p.id === activePlaceId,
          badge:
            badge.kind === 'none'
              ? undefined
              : { kind: badge.kind, count: badge.count, label: placeBadgeLabel(p.id, badge) },
        })),
        ...(settingsInMore
          ? [
              {
                key: SETTINGS_KEY,
                label: m.settings_page_title(),
                Icon: SlidersHorizontal,
                selected: settingsActive,
              },
            ]
          : []),
      ],
    },
  ]);

  /** Closes the "Plus" menu; the rail folds back unless the pointer is over it. */
  function closeMore(refocus = false) {
    moreMenu.close(refocus);
    if (!isHovering) isExpanded = false;
  }

  function selectMore(key: string) {
    const place = morePlaces.find((p) => p.id === key);
    const href = key === SETTINGS_KEY && settingsInMore ? '/settings' : place?.href;
    Log.d('AppSidebar', `more menu -> ${key}`);
    closeMore();
    if (!href) {
      Log.w('AppSidebar', `more menu: unknown entry ${key}`);
      return;
    }
    void gotoAppPath(href);
  }
</script>

<!-- Dimmed backdrop shown when the sidebar is expanded (smooth transition). -->
{#if isExpanded}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!--
    NAMED, because it is the thing that COVERS. `isExpanded` goes false the moment the pointer
    leaves the rail, but this element survives its own 300 ms fade and keeps taking every click
    underneath it for that whole time - so the rail's state does not answer "can I click yet" and
    the only honest answer is whether this div is still in the document. Without the name the
    question could only be asked as a geometry poll against a Tailwind class string.
  -->
  <div
    data-nav-backdrop
    class="fixed inset-0 top-(--app-content-top) z-(--z-nav-scrim) hidden bg-black/10 md:block dark:bg-black/30"
    transition:fade={{ duration: 300, easing: (t) => t * (2 - t) }}
    onclick={() => (isExpanded = false)}
  ></div>
{/if}

<!--
  NAMED LANDMARK. Two `<aside>` elements are on screen at once - this rail and the conversation
  list - and an unnamed complementary landmark is announced as just "complementary", so assistive
  technology offered the user two identical, indistinguishable regions. The name is also what lets a
  harness address one of them without resorting to pixel widths.
-->
<!--
  THE EXPANDED WIDTH IS MEASURED, NOT CHOSEN. The rail was `w-64` (256px), which leaves
  256 - 24 (px-3) - 28 (the icon) - 16 (gap-4) = 188px for the text, and every description in the
  list is wider than that - so the second line of every single row was truncated. `w-[21rem]`
  (336px) leaves 288px, and the widest description now measures 219px, which still fits once the
  unread badge takes its ~30px on the two rows that have one.

  This only became a reachable number after the settings row stopped borrowing
  `settings_page_subtitle` - a 47-character PAGE subtitle at 282px, where every other row uses a
  purpose-written `nav_*_desc` of 131-219px. Fitting that one string would have cost a 384px
  overlay; the outlier was the string, not the width.
-->
<!--
  ONE RUNG, ALWAYS, AND A TRANSITION THAT NAMES WHAT IT ANIMATES. The rail used to climb from a
  raw `z-20` to `--z-nav-rail` as it opened, which read as "it only needs to beat the scrim while
  the scrim exists". A z-index is an INTEGER, so `transition-all` interpolates it: measured on the
  local estate 2026-09-23, the rail computed 20, then 21, then 22 on successive frames instead of
  30. The scrim mounts at 22 in the same flush, so for the first frames of every open the thing the
  scrim is one rung UNDER was one rung OVER it - the scrim took the pointer, `mouseleave` fired on
  the rail, the panel collapsed, the scrim went with it and the pointer came back. Measured at the
  rail's own coordinates: 6 to 14 `mouseleave`s per hover, a ~190ms cycle, which is the flicker the
  user reported as "le volet ne s'ouvre plus au survol, les icones scintillent". Pinning the rung
  took it to 0 of 6 hovers, and removing the pin brought it back.

  IT WAS ALWAYS WRONG AND ONLY SHOWED ON 2026-09-22. Until #967 an unlayered theme rule was
  overriding `transition-property` on every `aside` in the app, so this `transition-all` animated
  nothing at all. Fixing that rule did not introduce the defect; it delivered it.

  So neither half is left to be re-derived: the rail carries `--z-nav-rail` whether it is open or
  shut - nothing in the ladder sits between the scrim's 22 and it - and the transition names its
  four properties, because `all` is a promise to animate whatever anyone adds next, including the
  next invariant that happens to be spelled as a number. The colours are named too: a bare
  `transition-[width]` wins over the `@layer base` crossfade and would drop the rail out of the
  theme fade that same commit restored.
-->
<aside
  aria-label={m.nav_main_landmark()}
  onmouseenter={handleMouseEnter}
  onmouseleave={handleMouseLeave}
  class="app-nav-rail bg-cn-surface fixed top-(--safe-area-inset-top) left-0 z-(--z-nav-rail) hidden h-[calc(var(--app-viewport-height,100dvh)-var(--safe-area-inset-top,0px))] flex-col overflow-hidden border-r border-black/5 shadow-[4px_0_24px_rgba(0,0,0,0.02)] transition-[width,background-color,color,border-color] duration-300 ease-out md:flex dark:border-white/10 dark:shadow-[4px_0_24px_rgba(0,0,0,0.2)] {isExpanded
    ? 'w-[21rem]'
    : 'w-[4.5rem]'}"
>
  <!-- The rail's badge, ONE drawing for a place and for the Plus button that folds several (collapsed: a dot; unfolded: the count). -->
  {#snippet collapsedDot(badge: PlaceBadge, label: string)}
    {#if badge.kind !== 'none' && !isExpanded}
      <span
        class="dark:ring-cn-ink absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full ring-2 ring-(--surface-elevated) {badge.kind ===
        'seen'
          ? 'bg-accent'
          : 'bg-red-500'}"
        data-badge-kind={badge.kind}
        role="img"
        aria-label={label}
      ></span>
    {/if}
  {/snippet}
  {#snippet expandedBadge(badge: PlaceBadge, label: string)}
    {#if badge.kind === 'new'}
      <span
        data-badge-kind="new"
        class="text-2xs ml-auto inline-flex shrink-0 items-center justify-center rounded-full bg-red-500 px-2 py-0.5 leading-none font-bold text-white shadow-sm shadow-red-500/30 transition-all duration-300
 {isExpanded ? 'scale-100 opacity-100 delay-100' : 'scale-75 opacity-0'}"
      >
        {badge.count > 99 ? '99+' : badge.count}
      </span>
    {:else if badge.kind === 'seen'}
      <span
        data-badge-kind="seen"
        role="img"
        aria-label={label}
        class="bg-accent ml-auto h-2.5 w-2.5 shrink-0 rounded-full transition-all duration-300
 {isExpanded ? 'scale-100 opacity-100 delay-100' : 'scale-75 opacity-0'}"
      ></span>
    {/if}
  {/snippet}
  <nav bind:this={navEl} class="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden p-2">
    {#each railPlaces as place (place.id)}
      {const PlaceIcon = $derived(getIcon(place.icon))}
      {const isActive = $derived(place.id === activePlaceId)}
      {const badge = $derived(placeBadge(place.id, isActive))}

      <a
        href={place.href}
        {@attach fromAction(preloadRouteOnView, () => place.href)}
        {@attach fromAction(guideAnchor, () => `nav.${place.id}`)}
        data-app-place={place.href}
        title={isExpanded ? undefined : place.label()}
        aria-current={isActive ? 'page' : undefined}
        class="group relative flex h-12 w-full items-center gap-4 overflow-hidden rounded-lg px-4 text-left transition-all duration-200
 {isActive
          ? 'bg-accent/15 text-accent-text shadow-accent/5 hover:bg-accent/25 shadow-sm'
          : 'text-text-muted hover:text-text-main hover:bg-black/10 dark:hover:bg-white/10'}"
      >
        <!-- Narrow left accent bar for the active item. -->
        {#if isActive}
          <div
            class="bg-accent absolute top-1/2 left-0 h-6 w-1 -translate-y-1/2 rounded-r-full shadow-[0_0_8px_color-mix(in_srgb,var(--accent)_60%,transparent)]"
          ></div>
        {/if}

        <!-- Icon container with scale-on-hover effect. -->
        <span
          class="relative flex w-7 shrink-0 items-center justify-center transition-transform duration-300 group-hover:scale-110"
        >
          <PlaceIcon size={22} strokeWidth={isActive ? 2.5 : 2} />

          <!-- Red dot mini-badge shown when the sidebar is collapsed. -->
          {@render collapsedDot(badge, placeBadgeLabel(place.id, badge))}
        </span>

        <!-- Label with slide-in animation and a short delay to avoid clipping during collapse.
             Color is pinned to its own 200ms/no-delay transition, matching the row's hover
             background (line 154) - `transition-all` bundled it with the 300ms+delay slide
             instead, so the text visibly lagged the background on hover (reported 2026-09-28). -->
        <span
          class="min-w-0 flex-1 overflow-hidden
 {isExpanded
            ? 'translate-x-0 opacity-100 [transition:color_200ms_ease-out,opacity_300ms_ease-out_75ms,transform_300ms_ease-out_75ms]'
            : '-translate-x-4 opacity-0 [transition:color_200ms_ease-out,opacity_300ms_ease-out,transform_300ms_ease-out]'}"
        >
          <span class="text-fade block text-sm leading-tight font-bold whitespace-nowrap">
            {place.label()}
          </span>
          <span
            class="text-fade mt-0.5 block text-xs leading-snug font-medium whitespace-nowrap opacity-70"
          >
            {place.description()}
          </span>
        </span>

        <!-- Full count badge, visible only when the sidebar is expanded. -->
        {@render expandedBadge(badge, placeBadgeLabel(place.id, badge))}
      </a>
    {/each}

    <!-- Always drawn when something overflowed: the places that do not fit, in the same order. -->
    {#if moreVisible}
      <span bind:this={moreMenu.anchor} class="flex w-full shrink-0">
        <Button
          variant="bare"
          data-nav-more
          title={isExpanded ? undefined : m.nav_more_label()}
          aria-haspopup="menu"
          aria-expanded={moreMenu.open}
          data-active={moreActive ? 'true' : undefined}
          onclick={() => moreMenu.toggle()}
          class="group relative flex h-12 w-full items-center gap-4 overflow-hidden rounded-lg px-4 text-left transition-all duration-200
 {moreActive
            ? 'bg-accent/15 text-accent-text shadow-accent/5 hover:bg-accent/25 shadow-sm'
            : 'text-text-muted hover:text-text-main hover:bg-black/10 dark:hover:bg-white/10'}"
        >
          {#if moreActive}
            <div
              class="bg-accent absolute top-1/2 left-0 h-6 w-1 -translate-y-1/2 rounded-r-full shadow-[0_0_8px_color-mix(in_srgb,var(--accent)_60%,transparent)]"
            ></div>
          {/if}
          <span
            class="relative flex w-7 shrink-0 items-center justify-center transition-transform duration-300 group-hover:scale-110"
          >
            <Ellipsis size={22} strokeWidth={moreActive ? 2.5 : 2} />
            {@render collapsedDot(moreBadge, moreBadgeLabel)}
          </span>
          <span
            class="min-w-0 flex-1 overflow-hidden
 {isExpanded
              ? 'translate-x-0 opacity-100 [transition:color_200ms_ease-out,opacity_300ms_ease-out_75ms,transform_300ms_ease-out_75ms]'
              : '-translate-x-4 opacity-0 [transition:color_200ms_ease-out,opacity_300ms_ease-out,transform_300ms_ease-out]'}"
          >
            <span class="text-fade block text-sm leading-tight font-bold whitespace-nowrap">
              {m.nav_more_label()}
            </span>
          </span>
          {@render expandedBadge(moreBadge, moreBadgeLabel)}
        </Button>
      </span>
    {/if}

    <!-- Settings: the LAST entry of the measured list, pinned at the bottom while it fits, the first one pushed into "Plus" otherwise (owner, 2026-12-09: every destination stays reachable). -->
    {#if settingsShown}
      <a
        href="/settings"
        data-nav-settings
        {@attach fromAction(preloadRouteOnView, () => '/settings')}
        title={isExpanded ? undefined : m.settings_page_title()}
        aria-current={settingsActive ? 'page' : undefined}
        class="group relative mt-auto flex h-12 w-full items-center gap-4 overflow-hidden rounded-lg px-4 text-left transition-all duration-200
   {settingsActive
          ? 'bg-accent/15 text-accent-text shadow-accent/5 hover:bg-accent/25 shadow-sm'
          : 'text-text-muted hover:text-text-main hover:bg-black/10 dark:hover:bg-white/10'}"
      >
        {#if settingsActive}
          <div
            class="bg-accent absolute top-1/2 left-0 h-6 w-1 -translate-y-1/2 rounded-r-full shadow-[0_0_8px_color-mix(in_srgb,var(--accent)_60%,transparent)]"
          ></div>
        {/if}

        <span
          class="relative flex w-7 shrink-0 items-center justify-center transition-transform duration-300 group-hover:scale-110"
        >
          <SlidersHorizontal size={22} strokeWidth={settingsActive ? 2.5 : 2} />
        </span>

        <span
          class="min-w-0 flex-1 overflow-hidden
   {isExpanded
            ? 'translate-x-0 opacity-100 [transition:color_200ms_ease-out,opacity_300ms_ease-out_75ms,transform_300ms_ease-out_75ms]'
            : '-translate-x-4 opacity-0 [transition:color_200ms_ease-out,opacity_300ms_ease-out,transform_300ms_ease-out]'}"
        >
          <span class="text-fade block text-sm leading-tight font-bold whitespace-nowrap">
            {m.settings_page_title()}
          </span>
          <span
            class="text-fade mt-0.5 block text-xs leading-snug font-medium whitespace-nowrap opacity-70"
          >
            {m.nav_settings_desc()}
          </span>
        </span>
      </a>
    {/if}
  </nav>
</aside>

<FloatingSurface
  open={moreMenu.open}
  asSheet={moreMenu.asSheet}
  anchor={moreMenu.anchor}
  label={m.nav_more_menu_label()}
  popoverWidth="content"
  onClose={closeMore}
>
  <MenuList sections={moreSections} label={m.nav_more_menu_label()} onSelect={selectMore} />
</FloatingSurface>
