<script lang="ts">
  import LetterboxedImage from '$lib/components/shared/LetterboxedImage.svelte';
  import ProfileBioMarkdown from '$lib/components/profile/ProfileBioMarkdown.svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import NeutralEventMark from './NeutralEventMark.svelte';
  import AddEventToCalendarButton from '$lib/components/calendar/AddEventToCalendarButton.svelte';
  import EventParticipationPanel from '$lib/components/calendar/EventParticipationPanel.svelte';
  import InstitutionReachChip from '$lib/components/posts/InstitutionReachChip.svelte';
  import {
    associationLogoSrc,
    eventIcsAbsoluteUrl,
    getPostLinkedToCalendarEvent,
    listEventCoOrganisers,
    type AssociationCalendarFeedEvent,
    type LinkedPostSummary,
  } from '$lib/associations/api';
  import type { AgendaExportEvent } from '$lib/calendar/agendaExport';
  import {
    eventOwners,
    eventSummary,
    isNeutralEvent,
    type EventOwnerIdentity,
  } from '$lib/calendar/feedEvents';
  import {
    CalendarClock,
    CalendarDays,
    ClipboardList,
    Newspaper,
    Pencil,
    Trash2,
  } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { describeRecurrence } from '$lib/calendar/recurrence';
  import { eventKey } from '$lib/calendar/eventKey';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { Log } from '$lib/utils/Log';
  import OccurrenceEditModal from './OccurrenceEditModal.svelte';
  import { isSession } from '$lib/calendar/occurrenceChange';

  interface Props {
    /** The event shown. The host mounts this only while one is open. */
    event: AssociationCalendarFeedEvent;
    /** The pencil: the right to REWRITE (the organiser's own members, decision 8). */
    canEdit?: boolean;
    /** The bin: the right to REGULATE by deleting (a validator and the platform admin keep it). */
    canDelete?: boolean;
    /**
     * Whether to name the owning association. False on that association's own page, where the
     * name is redundant; co-owners are listed either way, since they are never redundant.
     */
    showAssociation?: boolean;
    /** Called after the pencil hands the event over, so the host closes whatever holds this. */
    onClose: () => void;
    onEdit?: (ev: AssociationCalendarFeedEvent) => void;
    onDelete?: (id: string) => void;
    /**
     * Called after a SESSION of a series was changed from here (moved, reworded, cancelled,
     * restored): the host reloads its agenda. Without it the session editor is not offered, because a
     * list that cannot reload would keep showing the old session.
     */
    onOccurrenceChanged?: () => void | Promise<void>;
  }

  let {
    event,
    canEdit = false,
    canDelete = false,
    showAssociation = true,
    onClose,
    onEdit,
    onDelete,
    onOccurrenceChanged,
  }: Props = $props();

  let sessionEditorOpen = $state(false);

  /**
   * Owning association (unless suppressed) then co-owners, in display order - the same list the
   * grid paints its bands from, so the two cannot disagree about who an event belongs to.
   */
  const identityLinks = $derived.by(() => {
    const all = eventOwners(event);
    return showAssociation ? all : all.slice(1);
  });

  function formatEventRange(ev: AssociationCalendarFeedEvent): string {
    const s = new Date(ev.startsAt);
    const fmt = new Intl.DateTimeFormat(intlLocale(), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });
    if (!ev.endsAt) return fmt.format(s);
    const e = new Date(ev.endsAt);
    return `${fmt.format(s)} - ${new Intl.DateTimeFormat(intlLocale(), { hour: '2-digit', minute: '2-digit' }).format(e)}`;
  }

  /**
   * The reverse of `event.linkedFormId`: a post names its event, never the other way round, so
   * this is fetched rather than read off the event itself. Keyed on the event's own id so
   * switching between two open events (the grid's own re-render, not a remount) still refetches.
   */
  let linkedPost = $state<LinkedPostSummary | null>(null);
  $effect(() => {
    // A neutral event has no post: a post names its association, which the event hides (the server
    // refuses the link and the reverse read alike), so nothing is asked.
    const eventId = isNeutralEvent(event) ? undefined : event.id;
    if (!eventId) {
      linkedPost = null;
      return;
    }
    getPostLinkedToCalendarEvent(eventId)
      .then((res) => {
        linkedPost = res.linkedPost;
      })
      .catch((err) => {
        linkedPost = null;
        Log.d('calendarEventDetailModal.linkedPost failed', err);
      });
  });

  /**
   * HOW MANY CO-ORGANISATION PROPOSALS ARE STILL WAITING, shown only to who may write the event (the
   * states endpoint is for editors; a reader gets no line, and a refusal here is that, not a fault).
   * A pending proposal is nothing on the event until accepted, so this quiet line is the only place
   * the organiser side sees that more associations were asked.
   */
  let pendingCoOrganisers = $state(0);
  $effect(() => {
    const target = canEdit ? event : null;
    if (!target) {
      pendingCoOrganisers = 0;
      return;
    }
    let cancelled = false;
    listEventCoOrganisers(target.associationId, target.id)
      .then((states) => {
        if (!cancelled) pendingCoOrganisers = states.filter((s) => s.status === 'pending').length;
      })
      .catch((err) => {
        if (!cancelled) pendingCoOrganisers = 0;
        Log.d('calendarEventDetailModal.coOrganisers not readable', err);
      });
    return () => {
      cancelled = true;
    };
  });

  function toAgendaExport(ev: AssociationCalendarFeedEvent): AgendaExportEvent {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return {
      // One session exported alone keeps its own UID: two sessions sharing the series id would
      // overwrite each other in the calendar app.
      id: eventKey(ev),
      title: eventSummary(ev),
      description: ev.description,
      startsAt: ev.startsAt,
      endsAt: ev.endsAt,
      // A neutral event has no association page to point at - and must not name one: the agenda.
      sourceUrl: origin
        ? isNeutralEvent(ev)
          ? `${origin}/calendar`
          : `${origin}/associations/${encodeURIComponent(ev.associationSlug)}`
        : undefined,
      icsUrl:
        ev.status === 'validated'
          ? eventIcsAbsoluteUrl(ev.id, ev.startsAt, ev.icsSig) || undefined
          : undefined,
    };
  }
</script>

<div class="space-y-4 text-sm">
  <!--
        A PROPOSED EVENT SAYS SO HERE FIRST, BECAUSE THIS IS WHERE A READER DECIDES WHETHER TO COME.
        The month grid has always dimmed and dashed one; this modal is what the grid OPENS, and it
        said nothing at all until 2026-09-17 - so an event nobody has validated read exactly like a
        confirmed one at the moment it mattered most. The dashes are the same vocabulary the two row
        views use, and unlike them this surface has room to say it in a sentence rather than a
        tooltip.
      -->
  {#if event.status === 'pending'}
    <p class="border-cn-border text-text-muted rounded-xl border border-dashed px-3 py-2 text-xs">
      {m.calendar_event_pending_notice()}
    </p>
  {/if}

  <!-- Who an institution filed it for (owner, 2026-11-13): the posts' chip, same words. -->
  {#if event.reach}
    <div class="flex min-w-0">
      <InstitutionReachChip reach={event.reach} />
    </div>
  {/if}

  {#if identityLinks.length > 0}
    <div class="flex flex-wrap items-center gap-1.5" data-event-organisers>
      {#each identityLinks as link (link.associationId)}
        {#if link.neutral}
          <!-- A neutral event's "Campus": no association, so nothing to open. -->
          <span
            class="border-cn-border text-text-main inline-flex max-w-full items-center gap-1.5 rounded-full border bg-(--cn-surface) py-0.5 pr-2.5 pl-0.5 text-xs font-semibold"
            data-event-neutral
          >
            <NeutralEventMark size="sm" color={link.color} />
            <span class="truncate">{link.name}</span>
          </span>
        {:else}
          <a
            href="/associations/{encodeURIComponent(link.slug)}"
            class="border-cn-border text-text-main inline-flex max-w-full items-center gap-1.5 rounded-full border bg-(--cn-surface) py-0.5 pr-2.5 pl-0.5 text-xs font-semibold hover:underline"
          >
            <AssociationAvatar
              id={link.associationId}
              name={link.name}
              logoUrl={link.logoUrl}
              size="sm"
              shape="circle"
            />
            <span class="truncate">{link.name}</span>
          </a>
        {/if}
      {/each}
    </div>
  {/if}
  {#if pendingCoOrganisers > 0}
    <p class="text-text-muted -mt-2 text-xs" data-coorganisers-pending={pendingCoOrganisers}>
      {m.calendar_event_coorganisers_pending({ count: pendingCoOrganisers })}
    </p>
  {/if}

  <p class="text-text-muted flex items-center gap-2">
    <CalendarDays size={16} class="shrink-0" />
    {formatEventRange(event)}
  </p>
  {#if event.recurrence}
    <!-- A session of a series says so: the rule in words, so "every Monday" is read, not guessed. -->
    <p class="text-text-muted -mt-2 ml-6 text-xs" data-event-recurrence-summary>
      {describeRecurrence(event.recurrence, intlLocale())}
    </p>
    {#if event.movePending}
      <p class="text-text-muted -mt-2 ml-6 text-xs font-semibold" data-occurrence-move-pending>
        {m.calendar_occurrence_move_pending()}
      </p>
    {:else if event.moveRejected}
      <p class="text-red-err -mt-2 ml-6 text-xs font-semibold" data-occurrence-move-rejected>
        {event.moveRejectionReason
          ? m.calendar_occurrence_move_rejected_reason({ reason: event.moveRejectionReason })
          : m.calendar_occurrence_move_rejected()}
      </p>
    {:else if event.occurrenceChanged}
      <p class="text-text-muted -mt-2 ml-6 text-xs font-semibold" data-occurrence-changed>
        {m.calendar_occurrence_changed_badge()}
      </p>
    {/if}
  {/if}

  {#if associationLogoSrc(event.imageUrl)}
    <!-- THE POSTER IS THE INFORMATION, so it is shown whole. `object-cover` in a 13rem box cut
             an A4 poster (ratio 0.707, what an association actually posts) from the bottom up -
             exactly the band carrying the date, the place and the price. The modal has no
             dimensions to reserve a shape from, so it states a CEILING and lets the contained
             picture set its own height; the remainder is the picture again, blurred. -->
    <LetterboxedImage
      src={associationLogoSrc(event.imageUrl) ?? ''}
      alt={m.calendar_event_poster_alt()}
      class="border-cn-border/40 rounded-xl border"
      imgClass="max-h-(--media-max-height)"
    />
  {/if}

  {#if event.description?.trim()}
    <div class="border-cn-border/50 bg-cn-bg/30 rounded-xl border p-3">
      <ProfileBioMarkdown source={event.description} />
    </div>
  {/if}

  {#if event.linkedFormId}
    <a
      href="/forms/{encodeURIComponent(event.linkedFormId)}"
      class="border-cn-border bg-cn-bg text-text-main hover:border-accent/50 inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors"
    >
      <ClipboardList size={14} />
      {m.calendar_event_linked_form()}
    </a>
  {/if}

  <EventParticipationPanel eventId={event.id} occurrence={event.occurrenceKey ?? ''} />

  {#if linkedPost}
    <a
      href="/posts/{encodeURIComponent(linkedPost.id)}"
      class="border-cn-border bg-cn-bg text-text-main hover:border-accent/50 inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors"
    >
      <Newspaper size={14} />
      {m.calendar_event_linked_post()}
    </a>
  {/if}

  <div class="border-cn-border/60 flex flex-wrap items-center gap-2 border-t pt-2">
    <AddEventToCalendarButton event={toAgendaExport(event)} />
    {#if canEdit && onEdit}
      <Button
        variant="secondary"
        size="compact"
        onclick={() => {
          onEdit(event);
          onClose();
        }}
      >
        <Pencil size={14} />
        {m.common_edit_label()}
      </Button>
    {/if}
    {#if canEdit && onOccurrenceChanged && event.recurrence && isSession(event)}
      <Button
        variant="secondary"
        size="compact"
        onclick={() => (sessionEditorOpen = true)}
        data-occurrence-edit
      >
        <CalendarClock size={14} />
        {m.calendar_occurrence_edit_button()}
      </Button>
    {/if}
    {#if canDelete && onDelete}
      <Button variant="danger-outline" size="compact" onclick={() => onDelete?.(event.id)}>
        <Trash2 size={14} />
        {m.common_delete_button()}
      </Button>
    {/if}
  </div>
</div>

{#if onOccurrenceChanged && event.recurrence && isSession(event)}
  <OccurrenceEditModal
    open={sessionEditorOpen}
    {event}
    onClose={() => (sessionEditorOpen = false)}
    onChanged={onOccurrenceChanged}
  />
{/if}
