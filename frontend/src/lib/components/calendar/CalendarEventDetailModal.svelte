<script lang="ts">
  import Modal from '$lib/components/shared/Modal.svelte';
  import CalendarEventDetailBody from './CalendarEventDetailBody.svelte';
  import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    open: boolean;
    event: AssociationCalendarFeedEvent | null;
    /** The pencil: the right to REWRITE (the organiser's own members, decision 8). */
    canEdit?: boolean;
    /** The bin: the right to REGULATE by deleting (a validator and the platform admin keep it). */
    canDelete?: boolean;
    /**
     * Whether to name the owning association. False on that association's own page, where the
     * name is redundant; co-owners are listed either way, since they are never redundant.
     */
    showAssociation?: boolean;
    onClose: () => void;
    onEdit?: (ev: AssociationCalendarFeedEvent) => void;
    onDelete?: (id: string) => void;
    /** A session of a series was changed from the detail: reload the host's agenda. */
    onOccurrenceChanged?: () => void | Promise<void>;
  }

  /**
   * THE EVENT'S DETAIL IN A MODAL - a bottom sheet on a phone, a dialog elsewhere. The body is
   * `CalendarEventDetailBody`, shared with the agenda's right column and drawer (2026-12-18).
   */
  let {
    open,
    event,
    canEdit = false,
    canDelete = false,
    showAssociation = true,
    onClose,
    onEdit,
    onDelete,
    onOccurrenceChanged,
  }: Props = $props();
</script>

<Modal
  variant="form"
  {open}
  title={event?.title ?? m.calendar_event_fallback_title()}
  maxWidth="max-w-lg"
  {onClose}
>
  {#if open && event}
    <CalendarEventDetailBody
      {event}
      {canEdit}
      {canDelete}
      {showAssociation}
      {onClose}
      {onEdit}
      {onDelete}
      {onOccurrenceChanged}
    />
  {/if}
</Modal>
