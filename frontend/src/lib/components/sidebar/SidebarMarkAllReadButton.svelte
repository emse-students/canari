<script lang="ts">
  import { CheckCheck } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import { Log } from '$lib/utils/Log';

  interface Props {
    /** Whether the list holds something the press would change. */
    hasUnread: boolean;
    /** The mark-all action of the surface (Discussions or Communities). */
    onMarkAllRead: () => void;
    /** Extra classes, the header's own skin. */
    class?: string;
  }

  let { hasUnread, onMarkAllRead, class: className = '' }: Props = $props();

  function press() {
    Log.d('SIDEBAR', 'mark all read pressed');
    onMarkAllRead();
  }
</script>

<!-- "TOUT MARQUER COMME LU" AS A HEADER ICON (owner, 2026-12-10): it left the list flow, where a row
     appeared with every unread message and pushed the list down. The button is ALWAYS in the header,
     the same round icon box as the "+", and `disabled` while nothing is unread: its presence never changes, so
     nothing around it can move. -->
<Button
  type="button"
  icon
  variant="secondary"
  data-mark-all-read
  disabled={!hasUnread}
  onclick={press}
  class="shrink-0 rounded-full border border-white/45 dark:border-white/10 {className}"
  title={m.chat_mark_all_read()}
  aria-label={m.chat_mark_all_read()}
>
  <CheckCheck size={16} />
</Button>
