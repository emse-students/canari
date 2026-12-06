<script lang="ts">
  import { ScrollText } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { moderationReasonParts } from '$lib/moderation/notice';
  import type {
    ModerationJournalAct,
    ModerationJournalActedAs,
    ModerationJournalRow,
  } from '$lib/moderation/api';

  /**
   * THE MODERATION JOURNAL of `/admin/moderation` (decision 13): every act the caller's peers took,
   * and the caller's own, newest first - who acted, with which authority, on what, where. The server
   * already scoped the rows (a BDE's moderators see each other, an institution's see each other, a
   * bureau sees its own); this list only words them. It is read-only: an act is undone where it was
   * taken, never from its record.
   */
  interface Props {
    rows: ModerationJournalRow[];
    loading: boolean;
    /** True while the last page read was full: there may be older rows to read. */
    hasMore: boolean;
    /** Formats an ISO instant in the reader's locale (the page's one formatter). */
    formatDate: (iso: string) => string;
    /** Reads the next page. */
    onMore: () => void;
  }

  let { rows, loading, hasMore, formatDate, onMore }: Props = $props();

  const actLabel: Record<ModerationJournalAct, () => string> = {
    report_reviewed: m.moderation_journal_act_report_reviewed,
    report_dismissed: m.moderation_journal_act_report_dismissed,
    user_muted: m.moderation_journal_act_user_muted,
    user_unmuted: m.moderation_journal_act_user_unmuted,
    post_hidden: m.moderation_journal_act_post_hidden,
    post_unhidden: m.moderation_journal_act_post_unhidden,
    post_unmasked: m.moderation_journal_act_post_unmasked,
    post_deleted: m.moderation_journal_act_post_deleted,
    comment_removed: m.moderation_journal_act_comment_removed,
    comment_hidden: m.moderation_journal_act_comment_hidden,
    comment_restored: m.moderation_journal_act_comment_restored,
    live_cut: m.moderation_journal_act_live_cut,
    live_ended: m.moderation_journal_act_live_ended,
    live_viewer_removed: m.moderation_journal_act_live_viewer_removed,
    live_chat_line_hidden: m.moderation_journal_act_live_chat_line_hidden,
    broadcaster_withdrawn: m.moderation_journal_act_broadcaster_withdrawn,
    broadcaster_reinstated: m.moderation_journal_act_broadcaster_reinstated,
    game_score_removed: m.moderation_journal_act_game_score_removed,
    game_banned: m.moderation_journal_act_game_banned,
    game_unbanned: m.moderation_journal_act_game_unbanned,
    nickname_cleared: m.moderation_journal_act_nickname_cleared,
    moderation_read: m.moderation_journal_act_moderation_read,
    bio_erased: m.moderation_journal_act_bio_erased,
  };

  const actedAsLabel: Record<ModerationJournalActedAs, () => string> = {
    platform: m.moderation_journal_as_platform,
    moderator: m.moderation_journal_as_moderator,
    bureau: m.moderation_journal_as_bureau,
    author: m.moderation_journal_as_author,
  };

  /** An erased actor's row keeps the act and loses the name (`[deleted]:<row id>`). */
  function actorName(row: ModerationJournalRow): string {
    return row.actorName ?? m.moderation_journal_someone();
  }
</script>

<p class="text-text-muted mb-4 text-sm">{m.moderation_journal_intro()}</p>

{#if rows.length === 0 && loading}
  <div class="space-y-3">
    {#each { length: 3 } as _, i (i)}
      <div
        data-loading-skeleton
        class="border-cn-border bg-cn-surface animate-pulse space-y-2 rounded-2xl border p-4"
      >
        <div class="bg-cn-border/60 h-3 w-2/3 rounded"></div>
      </div>
    {/each}
  </div>
{:else if rows.length === 0}
  <div class="text-text-muted py-16 text-center" data-moderation-journal-empty>
    <ScrollText size={40} class="mx-auto mb-3 opacity-30" />
    <p class="font-medium">{m.moderation_journal_empty()}</p>
  </div>
{:else}
  <ol class="space-y-2">
    {#each rows as row (row.id)}
      <li
        class="border-cn-border bg-cn-surface flex items-start gap-3 rounded-2xl border p-3"
        data-moderation-journal-row={row.id}
        data-act={row.act}
      >
        <div class="mt-0.5 shrink-0"><Avatar userId={row.actorId} size="sm" /></div>
        <div class="min-w-0 flex-1 space-y-0.5">
          <p class="text-text-main text-sm">
            <span class="font-semibold">{actorName(row)}</span>
            {actLabel[row.act]()}
            {#if row.placeName}
              {m.moderation_journal_place({ place: row.placeName })}
            {/if}
          </p>
          {#if row.targetUserId}
            <p class="text-text-muted text-xs" data-moderation-journal-target>
              {m.moderation_journal_target_person({
                name: row.targetUserName ?? m.moderation_journal_someone(),
              })}
            </p>
          {/if}
          {#if row.reasonParts && moderationReasonParts(row.reasonParts.code, row.reasonParts.note)}
            <p class="text-text-muted text-xs" data-moderation-journal-reason>
              {m.moderation_journal_reason({
                reason: moderationReasonParts(row.reasonParts.code, row.reasonParts.note) ?? '',
              })}
            </p>
          {/if}
          <p class="text-text-muted text-2xs">
            {formatDate(row.createdAt)} · {actedAsLabel[row.actedAs]()}
          </p>
        </div>
      </li>
    {/each}
  </ol>
  {#if hasMore}
    <div class="mt-4 flex justify-center">
      <Button variant="secondary" {loading} disabled={loading} onclick={onMore}>
        {m.moderation_journal_more()}
      </Button>
    </div>
  {/if}
{/if}
