<script lang="ts">
  import { Send } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import { m } from '$lib/paraglide/messages';
  import { MESSAGE_MAX_LENGTH } from '$lib/vss/content';
  import type { TalkLine } from '$lib/vss/ownDossier.svelte';

  /**
   * THE TALK between a depositor and the referents. No date is drawn because none is kept: the hour of a
   * message would say when somebody was at their screen.
   */
  interface Props {
    lines: TalkLine[];
    nameOf: (account: string) => string;
    /** Sends a text; the field is emptied once it resolves with true. */
    onSend: (text: string) => Promise<boolean>;
    sending: boolean;
    /** Why nothing may be written any more, when nothing may. */
    closed?: string;
    /** What is typed and not sent, bound: leaving would lose it. */
    text: string;
    /**
     * Whose lines are this screen's own: null for the depositor (their lines carry no account), a
     * referent's account in the referents' space.
     */
    me?: string | null;
  }

  let { lines, nameOf, onSend, sending, closed, text = $bindable(), me = null }: Props = $props();

  async function send(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const wanted = text.trim();
    if (!wanted || sending) return;
    if (await onSend(wanted)) text = '';
  }
</script>

{#if lines.length === 0}
  <p class="text-text-muted text-sm">{m.vss_talk_empty()}</p>
{:else}
  <ol class="space-y-3" aria-label={m.vss_talk_title()} data-testid="vss-talk">
    {#each lines as line (`${line.seq}-${line.account}`)}
      {#if line.kind === 'arrival'}
        <li class="text-text-muted text-center text-xs">
          {m.vss_talk_joined({ name: nameOf(line.account) })}
        </li>
      {:else}
        {@const mine = line.account === me}
        <li class="flex flex-col {mine ? 'items-end' : 'items-start'}">
          <span class="text-text-muted mb-1 px-1 text-xs">
            {mine
              ? m.vss_talk_you()
              : line.account === null
                ? m.vss_talk_depositor()
                : nameOf(line.account)}
          </span>
          <p
            class="rounded-bubble max-w-[85%] px-4 py-2 text-sm break-words whitespace-pre-wrap {mine
              ? 'bg-accent text-on-accent'
              : 'bg-bubble-in text-text-main'}"
          >
            {#if line.text === null}<em>{m.vss_talk_unreadable()}</em>{:else}{line.text}{/if}
          </p>
        </li>
      {/if}
    {/each}
  </ol>
{/if}

{#if closed}
  <p class="text-text-muted mt-4 text-sm">{closed}</p>
{:else}
  <form class="mt-5 space-y-3" autocomplete="off" onsubmit={send}>
    <Textarea
      bind:value={text}
      label={m.vss_talk_field()}
      rows={3}
      maxlength={MESSAGE_MAX_LENGTH}
      disabled={sending}
      autocomplete="off"
    />
    <div class="flex justify-end">
      <Button type="submit" loading={sending} disabled={!text.trim()}>
        <Send size={16} class="mr-1.5" />{m.vss_talk_send()}
      </Button>
    </div>
  </form>
{/if}
