<script lang="ts">
  /**
   * THE CHAT KEPT WITH A REPLAY, drawn over the picture (docs/wiki/live-replays.md, "The chat is kept
   * with the replay"). Presentational: the pane hands it the lines already chosen for the playhead
   * (`replayChatWindow`), so a seek redraws exactly what the new moment says. Read-only apart from the
   * author's own delete: no composer, no reaction, no report. Pointer-transparent except the delete.
   */
  import { Trash2 } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { getUserDisplayNameSync } from '$lib/utils/users/displayName';
  import type { ReplayChatLine } from '$lib/live/replayChat';

  interface Props {
    lines: readonly ReplayChatLine[];
    /** The signed-in account: only its own lines carry the delete. */
    viewerId: string | null;
    /** The author removes their line from the replay. */
    onDelete(id: string): void;
  }

  let { lines, viewerId, onDelete }: Props = $props();

  function nameOf(line: ReplayChatLine): string {
    if (viewerId !== null && line.authorId === viewerId) return m.live_chat_you();
    return getUserDisplayNameSync(line.authorId) || m.live_chat_someone();
  }
</script>

{#if lines.length > 0}
  <ol
    class="pointer-events-none absolute inset-x-3 bottom-24 z-20 flex max-h-[30%] flex-col justify-end gap-1 overflow-hidden"
    aria-label={m.replay_chat_label()}
    data-replay-chat
  >
    {#each lines as line (line.id)}
      <li
        class="pointer-events-none flex items-start gap-2 text-sm text-white"
        data-replay-chat-line={line.id}
      >
        <span class="min-w-0 break-words [text-shadow:0_1px_3px_rgb(0_0_0/0.8)]">
          <span class="font-bold">{nameOf(line)}</span>
          {line.text}
        </span>
        {#if viewerId !== null && line.authorId === viewerId}
          <Button
            variant="bare"
            class="ui-icon-button pointer-events-auto shrink-0 rounded-full outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white"
            aria-label={m.replay_chat_delete()}
            title={m.replay_chat_delete()}
            onclick={() => onDelete(line.id)}
            data-replay-chat-delete
          >
            <Trash2 size={16} />
          </Button>
        {/if}
      </li>
    {/each}
  </ol>
{/if}
