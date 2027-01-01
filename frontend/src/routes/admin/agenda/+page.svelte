<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import { resolve } from '$app/paths';
  import { Log } from '$lib/utils/Log';
  import { currentUserId } from '$lib/stores/userState.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { markOwedEventDeletes, tapEventDelete } from '$lib/associations/eventDeleteWritesOwed';
  import { markQueueSeen } from '$lib/admin/adminQueueCounts.svelte';
  import { onMount } from 'svelte';
  import {
    listPendingCalendarEvents,
    validateAssociationCalendarEvent,
    rejectAssociationCalendarEvent,
    decideCalendarOccurrenceMove,
    associationLogoSrc,
    type AssociationCalendarFeedEvent,
    type PendingCalendarEvent,
    type PendingCalendarMove,
  } from '$lib/associations/api';
  import { Check, X, Trash2, ExternalLink } from '@lucide/svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import CalendarEventDetailModal from '$lib/components/calendar/CalendarEventDetailModal.svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { goto } from '$app/navigation';
  import { contrastColor, toHex } from '$lib/utils/color';
  import { m } from '$lib/paraglide/messages';
  import ModalOverlay from '$lib/components/shared/ModalOverlay.svelte';
  import {
    eventAccentColor,
    formatEventDateTimeRange,
    isNeutralEvent,
  } from '$lib/calendar/feedEvents';

  let events = $state<PendingCalendarEvent[]>([]);
  let loading = $state(true);
  let error = $state('');
  let actingId = $state<string | null>(null);

  /** Event currently being rejected - drives the reject modal. */
  let rejectTarget = $state<AssociationCalendarFeedEvent | null>(null);
  let rejectReason = $state('');
  let rejecting = $state(false);
  /** Set when the reject modal is for ONE MOVED SESSION of the validated series `rejectTarget` names. */
  let rejectMove = $state<PendingCalendarMove | null>(null);

  /** Event currently previewed in the shared detail modal (read-only). */
  let previewEvent = $state<AssociationCalendarFeedEvent | null>(null);

  /**
   * The date badge's colour: the calendar's own accent, so a neutral event wears "Campus"'s colour
   * here as on the agenda, never its BDE's.
   */
  function eventColor(ev: AssociationCalendarFeedEvent): string {
    return eventAccentColor(ev);
  }

  /**
   * Whether this viewer was told who files the event. A neutral event reaches a member outside its
   * BDE's agenda managers MASKED (the server blanks `associationId`): no owner to name, open or
   * delete through - the row is the BDE's managers' to act on.
   */
  function ownerKnown(ev: AssociationCalendarFeedEvent): boolean {
    return ev.associationId !== '';
  }

  async function load() {
    loading = true;
    error = '';
    try {
      const res = await listPendingCalendarEvents();
      if (!res.canValidate) {
        void goto(resolve('/dashboard'), { replace: true });
        return;
      }
      events = markOwedEventDeletes(res.events);
      // Listed, so no longer news: the navigation bar's dot goes out (owner, 2026-12-01).
      void markQueueSeen(
        'agenda',
        res.events.map((e) => e.id)
      );
    } catch (e) {
      Log.d('admin.agenda.load failed', e);
      error = m.common_generic_error_label();
      events = [];
    } finally {
      loading = false;
    }
  }

  onMount(load);

  async function validate(ev: AssociationCalendarFeedEvent) {
    actingId = ev.id;
    try {
      await validateAssociationCalendarEvent(ev.associationId, ev.id);
      await load();
    } catch (e) {
      Log.d('admin.agenda.validate failed', e);
      error = m.common_generic_error_label();
    } finally {
      actingId = null;
    }
  }

  function openRejectModal(
    ev: AssociationCalendarFeedEvent,
    move: PendingCalendarMove | null = null
  ) {
    rejectTarget = ev;
    rejectMove = move;
    rejectReason = '';
  }

  /** Whether the series itself waits (the buttons below the title) or only some moved sessions do. */
  function seriesWaits(ev: PendingCalendarEvent): boolean {
    return ev.status === 'pending';
  }

  /** The moved session of a validated series is validated, alone: the rest of the series stays as it was. */
  async function validateMove(ev: PendingCalendarEvent, move: PendingCalendarMove) {
    actingId = ev.id;
    try {
      await decideCalendarOccurrenceMove(ev.associationId, ev.id, move.key, move.scope, 'validate');
      await load();
    } catch (e) {
      Log.d('admin.agenda.validateMove failed', e);
      error = m.common_generic_error_label();
    } finally {
      actingId = null;
    }
  }

  function moveLine(move: PendingCalendarMove): string {
    return m.admin_agenda_move_line({
      from: formatEventDateTimeRange({ startsAt: move.originalStartsAt }),
      to: formatEventDateTimeRange(move),
    });
  }

  async function confirmReject() {
    if (!rejectTarget) return;
    rejecting = true;
    try {
      if (rejectMove) {
        await decideCalendarOccurrenceMove(
          rejectTarget.associationId,
          rejectTarget.id,
          rejectMove.key,
          rejectMove.scope,
          'reject',
          rejectReason
        );
      } else {
        await rejectAssociationCalendarEvent(
          rejectTarget.associationId,
          rejectTarget.id,
          rejectReason
        );
      }
      rejectTarget = null;
      rejectMove = null;
      await load();
    } catch (e) {
      Log.d('admin.agenda.confirmReject failed', e);
      error = m.common_generic_error_label();
    } finally {
      rejecting = false;
    }
  }

  async function remove(ev: AssociationCalendarFeedEvent) {
    if (
      !(await showConfirm(m.admin_agenda_delete_confirm_message({ title: ev.title }), {
        danger: true,
        confirmLabel: m.common_delete_button(),
      }))
    )
      return;
    actingId = ev.id;
    try {
      const userId = currentUserId();
      if (!userId) {
        Log.w('admin.agenda.remove', 'no signed-in account');
        error = m.common_generic_error_label();
        return;
      }
      const result = await tapEventDelete(userId, ev);
      Log.d('admin.agenda.remove', `delete of ${ev.id.slice(0, 8)}: ${result}`);
      if (result === 'pending') showToast(m.asso_calendar_delete_pending(), 'info');
      await load();
    } catch (e) {
      Log.d('admin.agenda.remove failed', e);
      error = m.common_generic_error_label();
    } finally {
      actingId = null;
    }
  }
</script>

<div class="space-y-4">
  <div>
    <h2 class="text-text-main text-lg font-bold">{m.admin_agenda_title()}</h2>
    <p class="text-text-muted mt-1 text-sm">
      {m.admin_agenda_subtitle()}
    </p>
  </div>

  {#if error}
    <div class="border-red-err/30 bg-red-err/10 text-red-err rounded-xl border px-4 py-3 text-sm">
      {error}
    </div>
  {/if}

  {#if loading}
    <div class="flex justify-center py-16">
      <div
        class="border-accent-icon h-8 w-8 animate-spin rounded-full border-4 border-t-transparent"
      ></div>
    </div>
  {:else if events.length === 0}
    <EmptyState layout="inline" titleLevel="p" title={m.admin_agenda_empty()} />
  {:else}
    <ul class="space-y-3">
      {#each events as ev (ev.id)}
        {const color = $derived(eventColor(ev))}
        {const fg = $derived(contrastColor(color))}
        {const logoSrc = $derived(
          isNeutralEvent(ev) ? null : associationLogoSrc(ev.associationLogoUrl)
        )}
        <li
          class="border-cn-border flex flex-col gap-4 rounded-2xl border bg-(--cn-surface) px-4 py-4 sm:flex-row sm:items-start"
          style="border-left:4px solid {color};"
        >
          <div
            class="relative flex h-12 w-12 shrink-0 flex-col items-center justify-center overflow-hidden rounded-xl text-sm font-bold"
            style="background:{color};color:{fg};"
          >
            {#if logoSrc}
              <img
                src={logoSrc}
                alt=""
                aria-hidden="true"
                class="absolute inset-0 h-full w-full object-cover opacity-25"
              />
            {/if}
            <span class="relative z-10 leading-none">{new Date(ev.startsAt).getDate()}</span>
          </div>
          <div class="min-w-0 flex-1 space-y-1">
            <p class="text-cn-dark/80 text-xs font-semibold">
              <!-- A moderator sees who files a neutral event AND that readers see "Campus". -->
              {#if isNeutralEvent(ev)}
                <span data-event-neutral>{m.calendar_neutral_label()}</span>
                {#if ownerKnown(ev)}
                  <span class="text-text-muted">·</span>
                {/if}
              {/if}
              {#if ownerKnown(ev)}
                <a
                  href="/associations/{encodeURIComponent(ev.associationSlug)}"
                  class="hover:underline"
                >
                  {isNeutralEvent(ev)
                    ? m.calendar_neutral_filed_by({ association: ev.associationName })
                    : ev.associationName}
                </a>
              {/if}
              {#each ev.coOwners ?? [] as co (co.associationId)}
                <span class="text-text-muted">·</span>
                <a href="/associations/{encodeURIComponent(co.slug)}" class="hover:underline">
                  {co.name}
                </a>
              {/each}
            </p>
            <Button
              variant="bare"
              type="button"
              onclick={() => (previewEvent = ev)}
              class="text-text-main hover:text-accent-text block text-left font-bold transition-colors"
            >
              {ev.title}
            </Button>
            <p class="text-text-muted text-xs">{formatEventDateTimeRange(ev)}</p>
            {#if ev.description?.trim()}
              <p class="text-text-muted line-clamp-2 text-sm whitespace-pre-wrap">
                {ev.description}
              </p>
            {/if}
            {#if (ev.pendingMoves ?? []).length > 0}
              <!-- A validated series with MOVED sessions: only those wait (owner, 2026-12-24). -->
              <div class="border-cn-border mt-2 space-y-2 rounded-xl border p-3" data-pending-moves>
                <p class="text-text-main text-xs font-bold">{m.admin_agenda_moves_heading()}</p>
                <ul class="space-y-2">
                  {#each ev.pendingMoves ?? [] as move (`${move.key}~${move.scope}`)}
                    <li class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <span class="text-text-muted text-xs">
                        {moveLine(move)}
                        {#if move.scope === 'following'}
                          {m.admin_agenda_move_following()}
                        {/if}
                      </span>
                      {#if ev.canValidate}
                        <span class="flex gap-2">
                          <Button
                            variant="secondary"
                            size="compact"
                            onclick={() => validateMove(ev, move)}
                            disabled={actingId === ev.id}
                          >
                            <Check size={14} />
                            {m.common_validate_button()}
                          </Button>
                          <Button
                            variant="danger-outline"
                            size="compact"
                            onclick={() => openRejectModal(ev, move)}
                            disabled={actingId === ev.id}
                          >
                            <X size={14} />
                            {m.admin_agenda_reject_button()}
                          </Button>
                        </span>
                      {/if}
                    </li>
                  {/each}
                </ul>
              </div>
            {/if}
          </div>
          <div class="flex shrink-0 flex-wrap gap-2">
            <!-- Per event, from the server: the BDE of THIS event association's space decides it
                 (WP6c step 2), so the queue may hold rows this viewer sees but does not judge. -->
            {#if ev.canValidate && seriesWaits(ev)}
              <Button
                variant="secondary"
                size="compact"
                onclick={() => validate(ev)}
                disabled={actingId === ev.id}
              >
                <Check size={14} />
                {m.common_validate_button()}
              </Button>
              <Button
                variant="danger-outline"
                size="compact"
                onclick={() => openRejectModal(ev)}
                disabled={actingId === ev.id}
              >
                <X size={14} />
                {m.admin_agenda_reject_button()}
              </Button>
            {/if}
            {#if ownerKnown(ev)}
              <a
                href="/associations/{encodeURIComponent(ev.associationSlug)}"
                class="border-cn-border hover:bg-cn-bg inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-semibold"
              >
                <ExternalLink size={14} />
                {m.admin_agenda_association_link_label()}
              </a>
              <Button
                variant="danger-outline"
                size="compact"
                onclick={() => remove(ev)}
                disabled={actingId === ev.id}
              >
                <Trash2 size={14} />
                {m.common_delete_button()}
              </Button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<!-- Read-only preview, reuses the same modal as the public agenda -->
<CalendarEventDetailModal
  open={previewEvent !== null}
  event={previewEvent}
  onClose={() => (previewEvent = null)}
/>

<!--
  Reject modal. It was the worst of the seven this component fused: a raw `z-50` that is not a rung
  of the ladder in `app.css` - it sits between `--z-page-overlay` (40) and `--z-toast` (310), so this
  dialog opened UNDERNEATH a toast - no portal, no Escape, no outside-click, and a panel painted
  `bg-white` by hand instead of the surface token.
-->
<ModalOverlay
  open={!!rejectTarget}
  onClose={() => {
    rejectTarget = null;
    rejectMove = null;
  }}
  label={m.admin_agenda_reject_modal_title({ title: rejectTarget?.title ?? '' })}
  role="alertdialog"
  panelClass="w-full max-w-md space-y-4 rounded-2xl bg-(--cn-surface) p-6 shadow-xl"
>
  {#if rejectTarget}
    <h3 class="text-text-main text-base font-bold">
      {rejectMove
        ? m.admin_agenda_move_reject_title({ title: rejectTarget.title })
        : m.admin_agenda_reject_modal_title({ title: rejectTarget.title })}
    </h3>
    <p class="text-text-muted text-sm">
      {rejectMove ? m.admin_agenda_move_reject_desc() : m.admin_agenda_reject_modal_desc()}
    </p>
    <div class="space-y-1.5">
      <span class="text-text-muted text-xs font-semibold">
        {m.admin_agenda_reject_reason_label()}
      </span>
      <Textarea
        bind:value={rejectReason}
        rows={3}
        maxlength={1000}
        placeholder={m.admin_agenda_reject_reason_placeholder()}
      />
    </div>
    <div class="flex justify-end gap-2">
      <Button
        variant="secondary"
        onclick={() => {
          rejectTarget = null;
          rejectMove = null;
        }}
      >
        {m.common_cancel_button()}
      </Button>
      <Button variant="danger" onclick={confirmReject} disabled={rejecting}>
        <X size={14} />
        {rejecting
          ? m.admin_agenda_reject_confirm_progress()
          : m.admin_agenda_reject_confirm_button()}
      </Button>
    </div>
  {/if}
</ModalOverlay>
