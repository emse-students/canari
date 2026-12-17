<script lang="ts">
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import SectionHub from '$lib/components/navigation/SectionHub.svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { settingsHubRows } from '$lib/settings/settingsSections';
  import type { HubRow } from '$lib/components/navigation/breadcrumb';
  import { LogOut } from '@lucide/svelte';
  import { createGuardedSignOut } from '$lib/stores/guardedSignOut.svelte';
  import { m } from '$lib/paraglide/messages';
  import {
    declareMinesweeperAchievement,
    fetchMyMinesweeperAchievements,
  } from '$lib/minesweeper/api';

  interface Props {
    /** A section is open beside the hub: its page heading is the document's h1, the hub's is a level 2. */
    detailOpen: boolean;
  }

  let { detailOpen }: Props = $props();

  /** Consecutive taps needed on the page header to unlock the easter egg. */
  const EASTER_EGG_TAPS = 5;
  /** Max gap between taps (ms); slower sequences reset the counter. */
  const EASTER_EGG_WINDOW_MS = 2000;

  // Account management hub: a list of sections, each a route segment (`/settings/<section>`).
  // Identity (avatar, bio, associations...) stays on /profile. Each section owns its own data
  // loading; the sign-in guard is the layout's. The hub is the MASTER of the settings
  // master-detail (`layout/MasterDetail.svelte`): the layout draws it beside every section.
  const signOut = createGuardedSignOut('settings');

  // Last, after "Delete my account": the same danger-tone action row as the dashboard's. It is an
  // action, not a place, so it is not in `settingsHubRows()` nor the search index (which lists places).
  const rows: HubRow[] = $derived([
    ...settingsHubRows(),
    {
      key: 'sign-out',
      label: m.dashboard_signout_label(),
      icon: LogOut,
      tone: 'danger' as const,
      onSelect: () => void signOut.run(),
      busy: signOut.busy,
    },
  ]);
  let tapCount = $state(0);
  let lastTapAt = 0;

  /** Counts rapid taps on the page header; opens Minesweeper after 5 in a row. */
  function onHeaderTap() {
    const now = Date.now();
    if (now - lastTapAt > EASTER_EGG_WINDOW_MS) tapCount = 0;
    lastTapAt = now;
    tapCount += 1;
    if (tapCount >= EASTER_EGG_TAPS) {
      tapCount = 0;
      void declareLegacyEntry();
      void goto(resolve('/games/play'));
    }
  }

  /**
   * The old way in is a fact only this phone sees: declared once, best effort, never blocking the way in. Not posted
   * when the account already holds it (one read; a failed read declares anyway, the server being idempotent).
   */
  async function declareLegacyEntry(): Promise<void> {
    try {
      const view = await fetchMyMinesweeperAchievements();
      if (view.earned.some((e) => e.id === 'og')) {
        console.debug('[settings] legacy entry already held: not declared');
        return;
      }
    } catch (err) {
      console.warn(
        '[settings] could not read the held achievements, declaring the legacy entry anyway',
        err
      );
    }
    await declareMinesweeperAchievement('legacy_entry');
  }
</script>

<!-- The 5-tap easter egg lives on the page header now: the raw device id that used to carry it was
     internal text on a user surface (design audit Q9, owner rule of 2026-10-31). -->
<div role="presentation" class="select-none" onclick={onHeaderTap}>
  <PageHeader
    title={m.settings_page_title()}
    subtitle={m.settings_page_subtitle()}
    headingLevel={detailOpen ? 2 : 1}
  />
</div>

<SectionHub {rows} label={m.settings_page_title()} />
