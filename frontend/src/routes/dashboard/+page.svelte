<script lang="ts">
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import SectionHub from '$lib/components/navigation/SectionHub.svelte';
  import SectionGrid from '$lib/components/navigation/SectionGrid.svelte';
  import { onMount } from 'svelte';
  import { createGuardedSignOut } from '$lib/stores/guardedSignOut.svelte';
  import { currentUserId, getSavedDisplayName, isGlobalAdmin } from '$lib/stores/user';
  import { ensureMyAssociations, getReviewerAccess, type Association } from '$lib/associations/api';
  import { adminScopeLabels, ensureMayOpenAdmin } from '$lib/admin/access';
  import { adminQueueCounts, loadAdminQueueCounts } from '$lib/admin/adminQueueCounts.svelte';
  import { isCanaquizAvailable } from '$lib/canaquiz/api';
  import { listMySchemes } from '$lib/vss/referent/api';
  import { timetableTabVisible, watchTimetableTab } from '$lib/timetable/timetableStore.svelte';
  import { fetchBureauLiveChatReports } from '$lib/moderation/api';
  import { dashboardHubGroups } from '$lib/navigation/dashboardSections';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  // THE MENU, the app's one hub (`dashboardSections.ts` is the table). Identity, the campus and
  // service tiles and Compte render on
  // the first frame from what is already held - sign-out is reachable whatever a probe does. The
  // probed groups wait for EVERY probe to settle (`allSettled`: a failure settles too) and are then
  // inserted above Compte with NO space reserved, so Compte can only move DOWN (manager, staff) and
  // never for a member; a probe that never answers leaves only a screen-reader status.
  let mayOpenAdmin = $state(false);
  let isReviewer = $state(false);
  let memberships = $state<Association[]>([]);
  let canaquizAvailable = $state(false);
  let bureauLiveChatPending = $state(0);
  let referentSeat = $state(false);
  let probesSettled = $state(false);
  const signOut = createGuardedSignOut('dashboard');
  // The Calendrier row follows the account's switch; the phone's bar draws no entry for it.
  watchTimetableTab();

  onMount(() => {
    Log.d('dashboard', 'mount: probing memberships, admin tier and reviewer access');
    void Promise.allSettled([
      // Reviewer access is independent of association status (external school/MDE staff).
      getReviewerAccess().then((v) => (isReviewer = v)),
      // ONE membership request, memoized: `ensureMayOpenAdmin` awaits the same promise for any
      // reader who is not a platform admin.
      ensureMyAssociations().then((list) => (memberships = list)),
      // The server's CanaQuiz switch: a 404 (off, as on production) hides the entry.
      isCanaquizAvailable().then((v) => (canaquizAvailable = v)),
      // The bureau's reported live chat lines still visible: the server answers [] to a reader who
      // speaks for no association, so only a holder with a line waiting gets the entry.
      fetchBureauLiveChatReports().then((list) => (bureauLiveChatPending = list.length)),
      // A referent seat: the schemes this account serves, a scheme its root has not opened yet
      // included. A failure hides the row and is logged here, so it is never a wrong row.
      listMySchemes()
        .then((list) => (referentSeat = list.length > 0))
        .catch((e) => {
          Log.d('dashboard', 'referent seat probe failed, the referents row stays hidden', e);
        }),
      // The SAME predicate `/admin` admits on, so no console is offered that would refuse its reader.
      ensureMayOpenAdmin().then((v) => {
        mayOpenAdmin = v;
        // The Administration row's badge is asked afresh here, as the unread count above is.
        if (v) void loadAdminQueueCounts();
      }),
    ]).then((results) => {
      // A failed probe hides only what it gates (its state keeps its `false` / `[]` default).
      for (const [i, r] of results.entries()) {
        if (r.status === 'rejected') {
          const probe = [
            'reviewer access',
            'memberships',
            'CanaQuiz switch',
            'bureau live reports',
            'referent seat',
            'admin tier',
          ][i];
          console.warn(
            `[dashboard] ${probe} probe failed, the rows it gates stay hidden`,
            r.reason
          );
        }
      }
      Log.d('dashboard', 'probes settled', { mayOpenAdmin, isReviewer, n: memberships.length });
      probesSettled = true;
    });
  });

  const groups = $derived(
    dashboardHubGroups(
      {
        userId: currentUserId(),
        displayName: getSavedDisplayName(),
        mayOpenAdmin,
        adminPending: adminQueueCounts.total,
        bureauLiveChatPending,
        adminScope: adminScopeLabels(isGlobalAdmin()),
        isReviewer,
        canaquizAvailable,
        referentSeat,
        timetableEnabled: timetableTabVisible(),
        memberships,
        probesSettled,
        signingOut: signOut.busy,
      },
      { signOut: () => void signOut.run() }
    )
  );
</script>

<PageContainer>
  <PageHeader title={m.nav_dashboard_label()} subtitle={m.dashboard_subtitle()} />
  <div class="space-y-6">
    {#each groups as group (group.key)}
      {#if group.key === 'account' && !probesSettled}
        {@render pending()}
      {/if}
      <section class="space-y-2" aria-labelledby={group.heading ? `group-${group.key}` : undefined}>
        {#if group.heading}
          <h2 id="group-{group.key}" class="text-text-muted scroll-mt-4 px-1 text-xs font-bold">
            {group.label}
          </h2>
        {/if}
        {#if group.layout === 'grid'}
          <SectionGrid rows={group.rows} label={group.label} />
        {:else}
          <SectionHub rows={group.rows} label={group.label} />
        {/if}
      </section>
    {/each}
  </div>
</PageContainer>

{#snippet pending()}
  <!-- The probed groups (managed associations, administration, documents) are still being asked
       for. NOTHING IS RESERVED: a reserved row collapsed for the commonest reader (a member, who
       gets no probed group) and Compte jumped UP, bringing sign-out under a finger aimed at
       settings. With no height here, a probed group can only push Compte DOWN, and only for a
       manager or staff. Out of the flow (`sr-only`): a status for assistive technology alone. -->
  <span data-dashboard-pending role="status" class="sr-only">{m.common_loading_label()}</span>
{/snippet}
