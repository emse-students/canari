<script lang="ts">
  import { ChevronLeft } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
  import CalendarEventDetailBody from './CalendarEventDetailBody.svelte';
  import { m } from '$lib/paraglide/messages';

  /**
   * AN EVENT'S DETAIL IN THE AGENDA'S RIGHT COLUMN (and its drawer), where the list was: same place,
   * nothing moves. "<- A venir" gives the list back. The body is the modal's own, so what an event
   * shows and who may edit or delete it cannot differ between the three places it opens.
   */
  interface Props {
    event: AssociationCalendarFeedEvent;
    canEdit: boolean;
    canDelete: boolean;
    onBack: () => void;
    onEdit: (event: AssociationCalendarFeedEvent) => void;
    onDelete: (id: string) => void;
    /** A session of a series was changed from the detail: reload the agenda. */
    onOccurrenceChanged?: () => void | Promise<void>;
  }

  let { event, canEdit, canDelete, onBack, onEdit, onDelete, onOccurrenceChanged }: Props =
    $props();
</script>

<div class="flex flex-col gap-3" data-agenda-detail>
  <!-- Back to the LIST in this very column, not a route: the header's back arrow does not apply. -->
  <Button variant="link" class="inline-flex items-center gap-1 self-start text-sm" onclick={onBack}>
    <ChevronLeft size={16} aria-hidden="true" />
    {m.calendar_upcoming_title()}
  </Button>
  <h2 class="text-text-main text-lg font-bold">{event.title}</h2>
  <CalendarEventDetailBody
    {event}
    {canEdit}
    {canDelete}
    onClose={onBack}
    {onEdit}
    {onDelete}
    {onOccurrenceChanged}
  />
</div>
