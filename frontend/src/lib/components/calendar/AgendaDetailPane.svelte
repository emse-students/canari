<script lang="ts">
  import { ArrowLeft } from '@lucide/svelte';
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
  }

  let { event, canEdit, canDelete, onBack, onEdit, onDelete }: Props = $props();
</script>

<div class="flex flex-col gap-3" data-agenda-detail>
  <button
    type="button"
    class="text-accent-text inline-flex items-center gap-1.5 self-start text-sm font-semibold hover:underline"
    onclick={onBack}
  >
    <ArrowLeft size={16} aria-hidden="true" />
    {m.calendar_upcoming_back()}
  </button>
  <h2 class="text-text-main text-lg font-bold">{event.title}</h2>
  <CalendarEventDetailBody {event} {canEdit} {canDelete} onClose={onBack} {onEdit} {onDelete} />
</div>
