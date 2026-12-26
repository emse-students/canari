<script lang="ts">
  import { ScrollText } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import Modal from '../shared/Modal.svelte';
  import Avatar from '../shared/Avatar.svelte';
  import UserName from '../shared/UserName.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import {
    channelService,
    COMMUNITY_JOURNAL_PAGE,
    type CommunityJournalRowDto,
  } from '$lib/services/ChannelService';
  import { communityNicknameScope } from '$lib/utils/users/conversationNicknames.svelte';
  import { refusalCode, refusalStatus } from '$lib/utils/apiRefusal';
  import { intlLocale } from '$lib/utils/intlLocale';

  /**
   * A COMMUNITY'S OWN MODERATION JOURNAL (owner, 2026-12-26): the nickname clears and message removals
   * of its moderators, read by its CURRENT moderators only - a moderator who loses the role gets a
   * refusal here, even for the lines of his own acts. The server holds no community name and no
   * message text: a line is an id and an act kind, and the names drawn here come from this client's own
   * profile and nickname state. Read-only: an act is undone where it was taken.
   */
  interface Props {
    open: boolean;
    /** The community (database id) whose journal is read. */
    workspaceId: string;
    onClose: () => void;
  }

  let { open, workspaceId, onClose }: Props = $props();

  let rows = $state<CommunityJournalRowDto[]>([]);
  let loading = $state(false);
  let hasMore = $state(false);
  /** The server refused the read: the viewer no longer moderates this community (the designed answer). */
  let refused = $state(false);
  /** A real failure of the first page: nothing to show. */
  let failed = $state(false);
  /** A real failure of a later page: the loaded rows stay, a small line says so. */
  let moreFailed = $state(false);

  const scope = $derived(communityNicknameScope(workspaceId));

  async function load(more: boolean): Promise<void> {
    const offset = more ? rows.length : 0;
    loading = true;
    failed = false;
    refused = false;
    moreFailed = false;
    try {
      const page = await channelService.listCommunityJournal(workspaceId, offset);
      rows = more ? [...rows, ...page] : page;
      hasMore = page.length >= COMMUNITY_JOURNAL_PAGE;
    } catch (e) {
      if (refusalStatus(e) === 403) {
        // The designed answer for a moderator who lost the role (or never was one): not a failure.
        console.info(
          `[JOURNAL] community ${workspaceId.slice(0, 8)}: refused (${refusalCode(e) ?? '403'})`
        );
        refused = true;
        rows = [];
        hasMore = false;
      } else {
        console.warn(`[JOURNAL] community ${workspaceId.slice(0, 8)} unreadable: ${String(e)}`);
        if (more) moreFailed = true;
        else {
          failed = true;
          rows = [];
          hasMore = false;
        }
      }
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    // Read afresh at every opening: the grant is re-read by the server each time, so a moderator
    // who lost the role since the last opening is refused rather than shown a stale page.
    if (open) void untrack(() => load(false));
  });

  function formatDate(iso: string): string {
    return new Date(iso).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' });
  }
</script>

<Modal variant="form" {open} {onClose} title={m.community_journal_title()} maxWidth="max-w-md">
  <div class="flex flex-col gap-4 px-1 pb-2">
    <p class="text-text-muted text-sm leading-relaxed">{m.community_journal_intro()}</p>
    {#if refused}
      <p class="text-text-muted text-sm" data-community-journal-refused>
        {m.community_journal_refused()}
      </p>
    {:else if failed}
      <p class="text-accent-text text-xs font-medium" data-community-journal-error>
        {m.community_journal_load_failed()}
      </p>
    {:else if rows.length === 0 && !loading}
      <div class="text-text-muted py-10 text-center" data-community-journal-empty>
        <ScrollText size={36} class="mx-auto mb-3 opacity-30" />
        <p class="font-medium">{m.community_journal_empty()}</p>
      </div>
    {/if}
    <ol class="space-y-2">
      {#each rows as row (row.id)}
        <li
          class="border-cn-border bg-cn-surface flex items-start gap-3 rounded-2xl border p-3"
          data-community-journal-row={row.id}
          data-act={row.act}
        >
          <div class="mt-0.5 shrink-0"><Avatar userId={row.actorId} size="sm" /></div>
          <div class="min-w-0 flex-1 space-y-0.5">
            <p class="text-text-main text-sm">
              <UserName userId={row.actorId} {scope} class="font-semibold" />
              {#if row.act === 'community_message_removed'}
                {m.community_journal_act_message_removed()}
              {:else if row.act === 'nickname_cleared'}
                {m.community_journal_act_nickname_cleared()}
                <UserName userId={row.targetId} {scope} class="font-semibold" />
              {:else}
                {m.community_journal_act_unknown()}
              {/if}
            </p>
            <p class="text-text-muted text-2xs">{formatDate(row.createdAt)}</p>
          </div>
        </li>
      {/each}
    </ol>
    {#if moreFailed}
      <p class="text-accent-text text-xs font-medium" data-community-journal-more-error>
        {m.community_journal_load_failed()}
      </p>
    {/if}
    {#if hasMore || moreFailed}
      <div class="flex justify-center">
        <Button variant="secondary" {loading} disabled={loading} onclick={() => void load(true)}>
          {m.moderation_journal_more()}
        </Button>
      </div>
    {/if}
  </div>
</Modal>
