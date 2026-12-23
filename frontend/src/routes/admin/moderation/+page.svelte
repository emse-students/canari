<script lang="ts">
  import { intlLocale } from '$lib/utils/intlLocale';
  import Button from '$lib/components/ui/Button.svelte';
  import { resolve } from '$app/paths';
  import { Log } from '$lib/utils/Log';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import { markQueueSeen } from '$lib/admin/adminQueueCounts.svelte';
  import { onMount, untrack } from 'svelte';
  import {
    Flag,
    UserX,
    RefreshCw,
    Check,
    X,
    UserCheck,
    EyeOff,
    Eye,
    Trash2,
    Eraser,
    Copy,
    ExternalLink,
    Radio,
    ScrollText,
    Pin,
  } from '@lucide/svelte';
  import ModerationPostPreviewModal from '$lib/components/moderation/ModerationPostPreviewModal.svelte';
  import ModerationActReasonDialog from '$lib/components/moderation/ModerationActReasonDialog.svelte';
  import type { ModerationActReason } from '$lib/moderation/reasons';
  import { ApiRefusalError } from '$lib/utils/apiRefusalError';
  import ModerationMuteDialog from '$lib/components/moderation/ModerationMuteDialog.svelte';
  import ModerationEraseBioDialog from '$lib/components/moderation/ModerationEraseBioDialog.svelte';
  import ModerationLiveBlock from '$lib/components/moderation/ModerationLiveBlock.svelte';
  import ModerationWithdrawnList from '$lib/components/moderation/ModerationWithdrawnList.svelte';
  import ModerationChatLineBlock from '$lib/components/moderation/ModerationChatLineBlock.svelte';
  import ModerationJournalList from '$lib/components/moderation/ModerationJournalList.svelte';
  import ModerationPinsList from '$lib/components/moderation/ModerationPinsList.svelte';
  import type {
    LiveBroadcasterStanding,
    LiveCutResult,
    LiveWithdrawalLift,
    LiveWithdrawalResult,
  } from '$lib/live/types';
  import { fetchWithdrawnBroadcasters, hideLiveMessage } from '$lib/live/api';
  import { liveStateLabels } from '$lib/moderation/liveState';
  import { describeModerationRefusal } from '$lib/moderation/moderationRefusal';
  import { createLatestOnly } from '$lib/utils/latestOnly';
  import {
    listReports,
    reviewReport,
    muteUser,
    unmuteUser,
    listMutedUsers,
    clearReportedNickname,
    deleteReportedComment,
    eraseUserBio,
    type ContentReport,
    listModerationJournal,
    MODERATION_JOURNAL_PAGE,
    type MutedUser,
    type ReportedLiveChatLine,
    type ModerationJournalRow,
  } from '$lib/moderation/api';
  import {
    listHiddenPosts,
    unhidePost,
    hidePost,
    deletePost,
    type HiddenPost,
  } from '$lib/posts/api';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { ensureContentModerator } from '$lib/associations/api';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { parseTab, tabUrl } from '$lib/navigation/tabQuery';
  import { internalPath } from '$lib/utils/internalPath';
  import { showToast } from '$lib/stores/toast.svelte';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import { getUserDisplayNameSync, resolveUserDisplayName } from '$lib/utils/users/displayName';
  import { m } from '$lib/paraglide/messages';
  import { copyId } from '$lib/utils/copyId';

  const TABS = ['reports', 'hidden', 'muted', 'withdrawn', 'journal', 'pins'] as const;
  type Tab = (typeof TABS)[number];

  // `?tab=` keeps the segment across a reload; written as a shallow `goto`, see `tabQuery`.
  // The pins tab lists spaces, which only the platform admin may enumerate (`listSpaces`): drawn for that tier, and a `?tab=pins` of anyone else lands on the reports.
  const showPinsTab = isGlobalAdmin();
  const firstTab = parseTab(page.url.searchParams.get('tab'), TABS, 'reports');
  let tab = $state<Tab>(firstTab === 'pins' && !showPinsTab ? 'reports' : firstTab);
  let reports = $state<ContentReport[]>([]);
  let mutedUsers = $state<MutedUser[]>([]);
  let hiddenPosts = $state<HiddenPost[]>([]);
  let loadingReports = $state(true);
  let withdrawn = $state<LiveBroadcasterStanding[]>([]);
  let loadingWithdrawn = $state(false);
  /** The withdrawn tab's own error: a failed read there must not clear the reports tab's. */
  let withdrawnError = $state('');
  /** Null until the first read answered: the tab badge says nothing rather than a false 0. */
  let withdrawnLoaded = $state(false);
  let loadingMuted = $state(false);
  let loadingHidden = $state(false);
  /** The moderation journal (decision 13): read on first view, a page at a time, newest first. */
  let journal = $state<ModerationJournalRow[]>([]);
  let loadingJournal = $state(false);
  let journalHasMore = $state(false);
  /** The journal tab's own error, as the withdrawn tab keeps its own. */
  let journalError = $state('');
  const beginJournalLoad = createLatestOnly();
  let error = $state('');
  let processingId = $state<string | null>(null);
  /** Resolved display names keyed by user ID. */
  let names = $state<Record<string, string>>({});
  let previewOpen = $state(false);
  let previewPostId = $state<string | null>(null);
  let eraseBioOpen = $state(false);
  let eraseBioLoading = $state(false);
  let eraseBioTarget = $state<{ userId: string; displayName: string; reportId: string } | null>(
    null
  );
  let muteDialogOpen = $state(false);
  let muteDialogLoading = $state(false);
  let muteDialogTarget = $state<{
    userId: string;
    displayName: string;
    reportId: string;
  } | null>(null);

  function openPostPreview(postId: string) {
    previewPostId = postId;
    previewOpen = true;
  }

  function closePostPreview() {
    previewOpen = false;
    previewPostId = null;
  }

  onMount(async () => {
    // The same tier the server accepts (`isContentModerator`): a platform admin, or a BDE member
    // holding MODERATE. Awaited rather than read off the store - this decides a redirect, and a
    // background probe would bounce a moderator who arrived here first.
    if (!isGlobalAdmin() && !(await ensureContentModerator())) {
      void goto(resolve('/'));
      return;
    }
    void loadReports();
    // The tab's badge is its count: read with the page, so it never claims 0 before the tab opens.
    void loadWithdrawn();
    // Arriving on `?tab=hidden|muted`: the other lists load on first view, so load the open one.
    if (tab === 'muted') void loadMuted();
    if (tab === 'hidden') void loadHidden();
    if (tab === 'journal') void loadJournal();
  });

  /**
   * Reads the journal: from the top (`more` false, a refresh) or the page after the rows held. A
   * newer read supersedes an older one, so a refresh racing a "show more" never interleaves pages.
   */
  async function loadJournal(more = false) {
    const isCurrent = beginJournalLoad();
    const offset = more ? journal.length : 0;
    loadingJournal = true;
    journalError = '';
    try {
      const page = await listModerationJournal(offset);
      if (!isCurrent()) {
        Log.d('admin.moderation.loadJournal', 'a newer load superseded this answer - ignored');
        return;
      }
      journal = more ? [...journal, ...page] : page;
      journalHasMore = page.length === MODERATION_JOURNAL_PAGE;
      Log.d('admin.moderation.loadJournal', `${page.length} rows at offset ${offset}`);
    } catch (e) {
      if (!isCurrent()) return;
      Log.w('admin.moderation.loadJournal failed', e);
      journalError = m.moderation_journal_error();
    } finally {
      if (isCurrent()) loadingJournal = false;
    }
  }

  /** Resolves a set of user IDs to display names asynchronously. */
  async function resolveNames(ids: string[]) {
    const unique = [...new Set(ids.filter(Boolean))];
    for (const id of unique) {
      if (!names[id]) names = { ...names, [id]: getUserDisplayNameSync(id, id) };
    }
    for (const id of unique) {
      void resolveUserDisplayName(id).then((n) => {
        if (n) names = { ...names, [id]: n };
      });
    }
  }

  /** Overlapping loads (refresh, the reload after a cut) keep only the latest answer. */
  const beginReportsLoad = createLatestOnly();
  const beginWithdrawnLoad = createLatestOnly();

  async function loadReports() {
    const isCurrent = beginReportsLoad();
    loadingReports = true;
    error = '';
    try {
      const fetched = await listReports();
      if (!isCurrent()) {
        Log.d('admin.moderation.loadReports', 'a newer load superseded this answer - ignored');
        return;
      }
      reports = fetched;
      const ids = reports.flatMap((r) =>
        [r.reporterId, r.reportedUserId].filter((id): id is string => Boolean(id))
      );
      await resolveNames(ids);
    } catch (e) {
      Log.d('admin.moderation.loadReports failed', e);
      if (isCurrent()) error = m.moderation_load_reports_error();
    } finally {
      if (isCurrent()) loadingReports = false;
    }
  }

  async function loadHidden() {
    loadingHidden = true;
    error = '';
    try {
      hiddenPosts = await listHiddenPosts();
      const ids = hiddenPosts.map((p) => p.authorId).filter((id): id is string => Boolean(id));
      await resolveNames(ids);
    } catch (e) {
      Log.d('admin.moderation.loadHidden failed', e);
      error = m.moderation_load_hidden_posts_error();
    } finally {
      loadingHidden = false;
    }
  }

  async function loadMuted() {
    loadingMuted = true;
    error = '';
    try {
      mutedUsers = await listMutedUsers();
      const ids = [
        ...mutedUsers.map((u) => u.userId),
        ...mutedUsers.filter((u) => u.mutedBy).map((u) => u.mutedBy!),
      ];
      await resolveNames(ids);
    } catch (e) {
      Log.d('admin.moderation.loadMuted failed', e);
      error = m.moderation_load_muted_users_error();
    } finally {
      loadingMuted = false;
    }
  }

  /** The accounts whose right to broadcast is withdrawn: read with no report in between. */
  async function loadWithdrawn() {
    const isCurrent = beginWithdrawnLoad();
    loadingWithdrawn = true;
    withdrawnError = '';
    try {
      const fetched = await fetchWithdrawnBroadcasters();
      if (!isCurrent()) {
        Log.d('admin.moderation.loadWithdrawn', 'a newer load superseded this answer - ignored');
        return;
      }
      withdrawn = fetched;
      withdrawnLoaded = true;
      Log.d('admin.moderation.loadWithdrawn', `${withdrawn.length} withdrawn`);
    } catch (e) {
      Log.d('admin.moderation.loadWithdrawn failed', e);
      if (isCurrent()) withdrawnError = m.moderation_load_withdrawn_error();
    } finally {
      if (isCurrent()) loadingWithdrawn = false;
    }
  }

  async function switchTab(t: Tab) {
    tab = t;
    error = '';
    void goto(resolve(internalPath(tabUrl(page.url, t, 'reports'))), {
      shallow: true,
      replace: true,
      state: page.state,
    });
    if (t === 'muted' && mutedUsers.length === 0) void loadMuted();
    if (t === 'hidden' && hiddenPosts.length === 0) void loadHidden();
    // Read on every visit: a withdrawal is rare and the list is the lift's door - never a stale one.
    if (t === 'withdrawn') void loadWithdrawn();
    if (t === 'journal' && journal.length === 0) void loadJournal();
  }

  async function handleReview(reportId: string, action: 'reviewed' | 'dismissed') {
    processingId = reportId;
    try {
      const updated = await reviewReport(reportId, action);
      reports = reports.map((r) => (r.id === reportId ? updated : r));
    } catch (e) {
      Log.d('admin.moderation.handleReview failed', e);
      error = m.common_generic_error_label();
    } finally {
      processingId = null;
    }
  }

  function displayNameFor(userId: string): string {
    return names[userId] ?? `${userId.slice(0, 8)}…`;
  }

  function openMuteDialog(userId: string, displayName: string, reportId: string) {
    muteDialogTarget = { userId, displayName, reportId };
    muteDialogOpen = true;
  }

  function closeMuteDialog() {
    if (muteDialogLoading) return;
    muteDialogOpen = false;
    muteDialogTarget = null;
  }

  /**
   * "Effacer la bio" on a report about a person (owner, 2026-11-15, decision 16): the dialog asks the
   * REQUIRED reason (recorded with the erased text, so a wrongful erasure is recoverable); the bio is
   * emptied, never rewritten, and the report is reviewed once it is. A refusal is named by its CODE and
   * leaves the report pending. An erasure that SUCCEEDED and a review that then failed is its own
   * message: the bio is gone, the report is still open.
   */
  function openEraseBioDialog(report: ContentReport) {
    if (report.contentType !== 'user' || !report.reportedUserId) return;
    eraseBioTarget = {
      userId: report.reportedUserId,
      displayName: displayNameFor(report.reportedUserId),
      reportId: report.id,
    };
    eraseBioOpen = true;
  }

  function closeEraseBioDialog() {
    if (eraseBioLoading) return;
    eraseBioOpen = false;
    eraseBioTarget = null;
  }

  async function confirmEraseBio(reason: string) {
    if (!eraseBioTarget) return;
    const { userId, reportId } = eraseBioTarget;
    eraseBioLoading = true;
    processingId = reportId;
    error = '';
    try {
      await eraseUserBio(userId, reason);
    } catch (e) {
      Log.d('admin.moderation.confirmEraseBio failed', e);
      error = describeModerationRefusal(e) ?? m.moderation_erase_bio_error();
      eraseBioLoading = false;
      processingId = null;
      return;
    }
    showToast(m.moderation_erase_bio_done(), 'info');
    try {
      const updated = await reviewReport(reportId, 'reviewed');
      reports = reports.map((r) => (r.id === reportId ? updated : r));
    } catch (e) {
      Log.w('admin.moderation.confirmEraseBio: bio erased, review failed', e);
      error = m.moderation_erase_bio_review_failed();
    } finally {
      eraseBioOpen = false;
      eraseBioTarget = null;
      eraseBioLoading = false;
      processingId = null;
    }
  }

  async function confirmMuteDialog(userVisibleReason: string) {
    if (!muteDialogTarget) return;
    muteDialogLoading = true;
    processingId = muteDialogTarget.reportId;
    error = '';
    try {
      await muteUser(muteDialogTarget.userId, userVisibleReason);
      await handleReview(muteDialogTarget.reportId, 'reviewed');
      muteDialogOpen = false;
      muteDialogTarget = null;
      if (tab === 'muted') void loadMuted();
    } catch (e) {
      Log.d('admin.moderation.confirmMuteDialog failed', e);
      error = m.moderation_mute_error();
    } finally {
      muteDialogLoading = false;
      processingId = null;
    }
  }

  /**
   * The removal the reason dialog is open for; null while it is closed. A queue report names its own
   * id (`reportId`, reviewed once the act has landed); a hidden-tab post has none. `authorId` is set
   * for "delete and mute".
   */
  type ActReasonTarget = {
    kind: 'hide' | 'delete-post' | 'delete-comment' | 'delete-hidden' | 'delete-mute-hidden';
    contentId: string;
    reportId?: string;
    authorId?: string;
  };
  let actReasonTarget = $state<ActReasonTarget | null>(null);
  let actReasonLoading = $state(false);
  /** A refusal of the act, shown INSIDE the dialog: the page banner behind it would go unseen. */
  let actReasonError = $state('');
  /** Whether the "delete and mute" of the open dialog already muted: a retry must not mute twice. */
  let actReasonMuted = $state(false);

  /**
   * Opens the reason dialog for a hide or a delete (decision 14): from the queue (a post or a
   * comment report) or from the hidden tab. It replaces the confirmation the deletes asked: the
   * dialog confirms, and the reason it carries is optional.
   */
  function askActReason(target: ActReasonTarget) {
    actReasonError = '';
    actReasonMuted = false;
    actReasonTarget = target;
  }

  function askForReport(kind: 'hide' | 'delete-post' | 'delete-comment', report: ContentReport) {
    if (report.contentType !== (kind === 'delete-comment' ? 'comment' : 'post')) return;
    askActReason({ kind, contentId: report.contentId, reportId: report.id });
  }

  function closeActReason() {
    if (actReasonLoading) return;
    actReasonTarget = null;
    actReasonError = '';
    actReasonMuted = false;
  }

  async function confirmActReason(why: ModerationActReason | undefined) {
    if (actReasonLoading || !actReasonTarget) return;
    const { kind, contentId, reportId, authorId } = actReasonTarget;
    actReasonLoading = true;
    processingId = reportId ?? contentId;
    actReasonError = '';
    Log.d(`admin.moderation.confirmActReason ${kind} reason=${why?.reason ?? 'none'}`);
    const deleting = kind !== 'hide';
    try {
      if (kind === 'delete-mute-hidden' && !actReasonMuted) {
        // The mute comes FIRST and a refusal STOPS the run: the post is deleted only once its writer
        // is muted, so the moderator is never told both happened when one did not. A mute that
        // landed is remembered, so a retry of a failed delete does not mute again.
        if (!authorId) throw new Error('confirmActReason: delete-and-mute without an author');
        try {
          await muteUser(authorId, why?.note?.trim() || undefined, why?.reason);
          actReasonMuted = true;
        } catch (e) {
          Log.w('admin.moderation.confirmActReason: mute refused, post kept', e);
          actReasonError = describeModerationRefusal(e) ?? m.moderation_mute_error();
          return;
        }
      }
      try {
        if (kind === 'hide') await hidePost(contentId, why);
        else if (kind === 'delete-comment') await deleteReportedComment(contentId, why);
        else await deletePost(contentId, why);
      } catch (e) {
        // A 404 on a delete is an ANSWER: the content is already gone (a retry after a lost
        // response), which is what the moderator asked for. Classified on the status and on WHO answered
        // (the app's gateway, never an edge's page), never on the message text.
        if (
          deleting &&
          e instanceof ApiRefusalError &&
          e.status === 404 &&
          e.origin === 'gateway'
        ) {
          Log.d(`admin.moderation.confirmActReason ${kind}: already gone, taken as done`);
        } else {
          throw e;
        }
      }
    } catch (e) {
      Log.d(`admin.moderation.confirmActReason ${kind} failed`, e);
      const fallback =
        kind === 'hide'
          ? m.moderation_hide_error()
          : kind === 'delete-comment'
            ? m.moderation_delete_comment_error()
            : m.moderation_delete_error();
      const said = describeModerationRefusal(e) ?? fallback;
      actReasonError = actReasonMuted ? `${m.moderation_act_reason_mute_applied()} ${said}` : said;
      return;
    } finally {
      actReasonLoading = false;
      processingId = null;
    }
    // The act landed: the dialog closes BEFORE anything else runs, so a failure after this point can
    // never leave it up for a second confirm on a post that is already gone.
    actReasonTarget = null;
    actReasonMuted = false;
    error = '';
    if (kind === 'hide' && tab === 'hidden') void loadHidden();
    if (kind === 'delete-post' || kind === 'delete-hidden' || kind === 'delete-mute-hidden') {
      hiddenPosts = hiddenPosts.filter((p) => p.id !== contentId);
    }
    if (reportId) await handleReview(reportId, 'reviewed');
  }

  /** Clears the reported nickname (recourse), which reviews the report; the queue is then re-read. */
  async function handleClearNickname(report: ContentReport) {
    if (report.contentType !== 'nickname') return;
    processingId = report.id;
    error = '';
    try {
      await clearReportedNickname(report.id);
      await loadReports();
    } catch (e) {
      Log.d('admin.moderation.handleClearNickname failed', e);
      error = describeModerationRefusal(e) ?? m.moderation_clear_nickname_error();
    } finally {
      processingId = null;
    }
  }

  async function handleUnmute(userId: string) {
    processingId = userId;
    try {
      await unmuteUser(userId);
      mutedUsers = mutedUsers.filter((u) => u.userId !== userId);
    } catch (e) {
      Log.d('admin.moderation.handleUnmute failed', e);
      error = m.common_generic_error_label();
    } finally {
      processingId = null;
    }
  }

  async function handleRestore(postId: string) {
    processingId = postId;
    try {
      await unhidePost(postId);
      hiddenPosts = hiddenPosts.filter((p) => p.id !== postId);
    } catch (e) {
      Log.d('admin.moderation.handleRestore failed', e);
      error = describeModerationRefusal(e) ?? m.moderation_restore_error();
    } finally {
      processingId = null;
    }
  }

  function formatDate(iso: string): string {
    const locale = intlLocale();
    return new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
  }

  function excerpt(markdown: string, max = 220): string {
    const plain = markdown.replace(/[#*`_~[\]]/g, '').trim();
    return plain.length > max ? plain.slice(0, max) + '…' : plain;
  }

  const reasonLabel: Record<string, string> = $derived({
    spam: m.moderation_reason_spam(),
    harassment: m.moderation_reason_harassment(),
    inappropriate: m.moderation_reason_inappropriate(),
    other: m.moderation_reason_other(),
  });

  const statusLabel: Record<ContentReport['status'], string> = $derived({
    pending: m.moderation_pending(),
    reviewed: m.moderation_reviewed(),
    dismissed: m.moderation_dismissed(),
  });

  const statusClass: Record<ContentReport['status'], string> = {
    pending: 'bg-amber-warn/15 text-amber-warn-text',
    reviewed: 'bg-green-100 text-green-700',
    dismissed: 'bg-gray-100 text-text-muted',
  };

  const contentTypeLabel: Record<ContentReport['contentType'], string> = $derived({
    post: m.moderation_post(),
    comment: m.moderation_comment(),
    user: m.moderation_user(),
    live: m.moderation_type_live(),
    live_chat: m.moderation_type_live_chat(),
    nickname: m.moderation_type_nickname(),
  });

  const liveStateLabel = $derived(liveStateLabels());

  /** A live was cut from a report row: say what the server did, then read the queue again. */
  async function handleLiveCut(result: LiveCutResult) {
    Log.d(
      'admin.moderation.handleLiveCut',
      `${result.liveId} ${result.newlyCut ? 'cut' : 'already cut'} (${result.priorCuts} prior)`
    );
    showToast(
      result.newlyCut ? m.moderation_live_cut_done() : m.moderation_live_cut_already(),
      'info'
    );
    await loadReports();
  }

  /**
   * A reported chat line hidden from its report row (decision 18): the line is erased on its live
   * wherever it is still served, and the server closes every open report on it - also after the
   * live ended. Then the queue is read again.
   */
  async function handleChatLineHide(line: ReportedLiveChatLine) {
    Log.d('admin.moderation.handleChatLineHide', `${line.messageId} on ${line.liveId}`);
    try {
      const hidden = await hideLiveMessage(line.liveId, line.messageId);
      // An open live's hide closes no report: the toast says what the server did.
      showToast(
        hidden.closedReports > 0
          ? m.moderation_chat_line_hidden_closed()
          : m.moderation_chat_line_hidden(),
        'info'
      );
    } catch (e) {
      Log.w('admin.moderation.handleChatLineHide', `refused: ${String(e)}`);
      showToast(m.moderation_chat_line_hide_failed(), 'error');
    }
    await loadReports();
  }

  /** A broadcaster's right was given back from a report row: say what the server did, then re-read. */
  async function handleLiveLifted(result: LiveWithdrawalLift) {
    Log.d(
      'admin.moderation.handleLiveLifted',
      `${result.userId} ${result.lifted ? 'lifted' : 'was not withdrawn'}`
    );
    showToast(
      result.lifted ? m.moderation_live_lift_done() : m.moderation_live_lift_already(),
      'info'
    );
    await Promise.all([loadReports(), loadWithdrawn()]);
  }

  /** A broadcaster's right was withdrawn from a report row: say what the server did, then re-read. */
  async function handleLiveWithdrawn(result: LiveWithdrawalResult) {
    Log.d(
      'admin.moderation.handleLiveWithdrawn',
      `${result.newlyWithdrawn ? 'withdrawn' : 'already withdrawn'} (${result.cutsOnRecord} cuts)`
    );
    showToast(
      result.newlyWithdrawn
        ? m.moderation_live_withdraw_done()
        : m.moderation_live_withdraw_already(),
      'info'
    );
    await loadReports();
  }

  const pendingReports = $derived(reports.filter((r) => r.status === 'pending'));

  // THE REPORTS THE PAGE DRAWS ARE NO LONGER NEWS (owner, 2026-12-01): once the pending ones are on
  // screen - the reports tab, loaded - the navigation bar's dot goes out for them, on every device.
  // The ids are the ones drawn, so a report filed after this read stays new. The server lists the
  // pending reports FIRST, so a pending one is never crowded off the page by newer handled ones.
  $effect(() => {
    if (tab !== 'reports' || loadingReports) return;
    const drawn = pendingReports.map((r) => r.id);
    // UNTRACKED: the store reads the server's unseen counts, and an effect that followed them would
    // send again at every answer. This effect runs once per drawn set, and only that.
    untrack(() => void markQueueSeen('moderation', drawn));
  });
  const resolvedReports = $derived(reports.filter((r) => r.status !== 'pending'));
</script>

<PageHeader title={m.moderation_title()} subtitle={m.moderation_subtitle()}>
  {#snippet actions()}
    <Button
      variant="bare"
      onclick={() => {
        if (tab === 'reports') void loadReports();
        else if (tab === 'hidden') void loadHidden();
        else if (tab === 'withdrawn') void loadWithdrawn();
        else if (tab === 'journal') void loadJournal();
        else if (tab === 'muted') void loadMuted();
        // The pins tab reads its own list when a space is chosen; it has nothing to refresh here.
      }}
      disabled={loadingReports ||
        loadingHidden ||
        loadingMuted ||
        loadingWithdrawn ||
        loadingJournal}
      class="ui-icon-button border-cn-border text-text-muted hover:text-text-main rounded-xl border transition-colors disabled:opacity-40"
      aria-label={m.moderation_refresh()}
    >
      <RefreshCw
        size={18}
        class={loadingReports || loadingHidden || loadingMuted || loadingWithdrawn || loadingJournal
          ? 'animate-spin'
          : ''}
      />
    </Button>
  {/snippet}
</PageHeader>

<!-- Tabs -->
<SegmentedControl
  class="mb-6"
  items={[
    {
      key: 'reports',
      label: m.moderation_reports_tab(),
      icon: Flag,
      badge: pendingReports.length,
      badgeClass: 'bg-red-500 text-white',
    },
    {
      key: 'hidden',
      label: m.moderation_hidden_tab(),
      icon: EyeOff,
      badge: hiddenPosts.length,
      badgeClass: 'bg-orange-500 text-white',
    },
    {
      key: 'muted',
      label: m.moderation_muted_tab(),
      icon: UserX,
      badge: mutedUsers.length,
      badgeClass: 'bg-gray-500 text-white',
    },
    {
      key: 'withdrawn',
      label: m.moderation_withdrawn_tab(),
      icon: Radio,
      badge: withdrawnLoaded ? withdrawn.length : 0,
      badgeClass: 'bg-red-500 text-white',
    },
    { key: 'journal', label: m.moderation_journal_tab(), icon: ScrollText },
    ...(showPinsTab ? [{ key: 'pins' as const, label: m.moderation_pins_tab(), icon: Pin }] : []),
  ]}
  value={tab}
  onSelect={switchTab}
  label={m.moderation_title()}
  tone="yellow"
/>

{#if error}
  <div class="bg-red-err/10 text-red-err border-red-err/30 mb-6 rounded-xl border p-4 text-sm">
    {error}
  </div>
{/if}

<!-- ── Reports tab ────────────────────────────────────────────────────────── -->
{#if tab === 'reports'}
  {#if loadingReports}
    <div class="space-y-3">
      {#each { length: 3 } as _, i (i)}
        <div
          data-loading-skeleton
          class="border-cn-border bg-cn-surface animate-pulse space-y-2 rounded-2xl border p-5"
        >
          <div class="bg-cn-border/60 h-3 w-2/3 rounded"></div>
          <div class="bg-cn-border/40 h-3 w-full rounded"></div>
        </div>
      {/each}
    </div>
  {:else if reports.length === 0}
    <div class="text-text-muted py-16 text-center">
      <Flag size={40} class="mx-auto mb-3 opacity-30" />
      <p class="font-medium">{m.moderation_no_reports()}</p>
    </div>
  {:else}
    <!-- Pending reports -->
    {#if pendingReports.length > 0}
      <h2 class="text-text-muted mb-3 text-sm font-bold">
        {m.moderation_pending_header_label({ count: pendingReports.length })}
      </h2>
      <div class="mb-8 space-y-3">
        {#each pendingReports as report (report.id)}
          <div class="border-cn-border bg-cn-surface rounded-2xl border p-4 shadow-sm">
            <!-- Header row -->
            <div class="mb-3 flex flex-wrap items-center gap-2">
              <span
                class="bg-cn-border/40 text-text-muted text-2xs rounded-full px-2 py-0.5 font-bold"
              >
                {contentTypeLabel[report.contentType]}
              </span>
              <span
                class="text-amber-warn-text bg-amber-warn/10 text-2xs rounded-full px-2 py-0.5 font-semibold"
              >
                {reasonLabel[report.reason] ?? report.reason}
              </span>
              <span class="text-text-muted text-2xs ml-auto">{formatDate(report.createdAt)}</span>
            </div>

            <!-- People row -->
            <div class="mb-3 space-y-1.5">
              <div class="text-text-muted flex items-center gap-2 text-xs">
                <Flag size={12} class="shrink-0 opacity-60" />
                <span>
                  {m.moderation_signale_par()} :
                  <span class="text-text-main font-medium">
                    {names[report.reporterId] ?? report.reporterId.slice(0, 8) + '…'}
                  </span>
                </span>
              </div>
              {#if report.reportedUserId}
                <div class="text-text-muted flex items-center gap-2 text-xs">
                  <UserX size={12} class="shrink-0 opacity-60" />
                  <span>
                    {m.moderation_auteur_contenu()} :
                    <span class="text-text-main font-medium">
                      {names[report.reportedUserId] ?? report.reportedUserId.slice(0, 8) + '…'}
                    </span>
                  </span>
                </div>
              {/if}
            </div>

            <!-- Details -->
            {#if report.details}
              <p class="text-text-muted mb-3 rounded-lg bg-black/5 px-3 py-2 text-xs italic">
                "{report.details}"
              </p>
            {/if}

            <!-- The reported live: its state, its broadcaster's record, and the cut -->
            {#if report.contentType === 'live' && report.live}
              <ModerationLiveBlock
                liveId={report.contentId}
                live={report.live}
                {formatDate}
                reasonLabel={(code) => reasonLabel[code] ?? code}
                onCut={handleLiveCut}
                onWithdrawn={handleLiveWithdrawn}
                onStale={() => void loadReports()}
                onLifted={handleLiveLifted}
                mayActOnBroadcaster={report.canMuteReportedUser === true}
              />
            {/if}

            <!-- The reported chat line: its integrity, and the live it was written in -->
            {#if report.contentType === 'live_chat'}
              <ModerationChatLineBlock
                line={report.liveChat ?? null}
                onHide={report.status === 'pending' ? handleChatLineHide : undefined}
              />
            {/if}

            <!-- Content preview -->
            {#if report.contentPreview && report.contentType !== 'live'}
              <div class="mb-3 rounded-lg bg-black/5 px-3 py-2">
                {#if report.contentType === 'post'}
                  <Button
                    variant="bare"
                    type="button"
                    onclick={() => openPostPreview(report.contentId)}
                    class="text-text-main w-full text-left text-xs leading-relaxed transition-opacity hover:opacity-80"
                    title={m.moderation_preview_full_label()}
                  >
                    {excerpt(report.contentPreview, 200)}
                  </Button>
                {:else}
                  <p class="text-text-main text-xs leading-relaxed">
                    {excerpt(report.contentPreview, 180)}
                  </p>
                {/if}
              </div>
            {/if}

            <!-- ID + navigation (a live carries its own id link in its block) -->
            <div class="mb-3 flex items-center gap-2" class:hidden={report.contentType === 'live'}>
              <Button
                variant="bare"
                onclick={() => void copyId(report.contentId)}
                class="text-text-muted hover:text-text-muted text-2xs flex items-center gap-1 font-mono transition-colors"
                title={m.admin_copy_id_label()}
              >
                {report.contentId.slice(0, 8)}…
                <Copy size={10} />
              </Button>
              {#if report.contentType === 'post'}
                <Button
                  variant="bare"
                  type="button"
                  onclick={() => openPostPreview(report.contentId)}
                  class="text-accent-text text-2xs ml-auto flex items-center gap-1 font-semibold hover:underline"
                  title={m.moderation_preview_post_label()}
                >
                  <Eye size={11} />
                  {m.moderation_apercu()}
                </Button>
                <a
                  href="/posts/{report.contentId}"
                  target="_blank"
                  class="text-text-muted hover:text-text-main text-2xs flex items-center gap-1 font-semibold"
                  title={m.moderation_open_post_label()}
                >
                  <ExternalLink size={11} />
                  {m.moderation_ouvrir()}
                </a>
              {:else if report.contentType === 'comment' && report.postId}
                <a
                  href="/posts/{report.postId}"
                  target="_blank"
                  class="text-text-muted hover:text-text-main text-2xs ml-auto flex items-center gap-1 font-semibold"
                  title={m.moderation_open_post_with_comment_label()}
                >
                  <ExternalLink size={11} />
                  {m.moderation_voir_post_label()}
                </a>
              {:else if report.contentType === 'user'}
                <a
                  href="/profile/{report.contentId}"
                  target="_blank"
                  class="text-text-muted hover:text-text-main text-2xs ml-auto flex items-center gap-1 font-semibold"
                  title={m.moderation_open_profile_label()}
                >
                  <ExternalLink size={11} />
                  {m.moderation_voir_profil_label()}
                </a>
              {/if}
            </div>

            <!-- Actions -->
            <div class="border-cn-border/40 space-y-2 border-t pt-2">
              <div class="flex flex-wrap items-center gap-2">
                <Button
                  requiresServer
                  variant="secondary"
                  size="compact"
                  onclick={() => handleReview(report.id, 'reviewed')}
                  disabled={processingId === report.id}
                >
                  <Check size={13} />
                  {m.moderation_marquer_traite()}
                </Button>
                <Button
                  requiresServer
                  variant="secondary"
                  size="compact"
                  onclick={() => handleReview(report.id, 'dismissed')}
                  disabled={processingId === report.id}
                >
                  <X size={13} />
                  {m.moderation_ignorer()}
                </Button>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <!-- A BDE moderator mutes the people of its own spaces only (2026-11-02). -->
                {#if report.canMuteReporter === true}
                  <Button
                    requiresServer
                    variant="danger-outline"
                    size="compact"
                    onclick={() =>
                      openMuteDialog(
                        report.reporterId,
                        displayNameFor(report.reporterId),
                        report.id
                      )}
                    disabled={processingId === report.id}
                    title={m.moderation_mute_reporter_hint()}
                  >
                    <UserX size={13} />
                    {m.moderation_muter_signaleur()}
                  </Button>
                {/if}
                {#if report.reportedUserId && report.canMuteReportedUser === true}
                  <Button
                    requiresServer
                    variant="danger-outline"
                    size="compact"
                    onclick={() =>
                      openMuteDialog(
                        report.reportedUserId!,
                        displayNameFor(report.reportedUserId!),
                        report.id
                      )}
                    disabled={processingId === report.id}
                    title={m.moderation_mute_author_hint()}
                  >
                    <UserX size={13} />
                    {m.moderation_muter_auteur()}
                  </Button>
                {/if}
                <!-- The bio is the person's own text: only a report about the PERSON offers its
                     erasure, to the same reach as the mute (decision 16). -->
                {#if report.status === 'pending' && report.contentType === 'user' && report.reportedUserId && report.canMuteReportedUser === true}
                  <Button
                    requiresServer
                    variant="danger-outline"
                    size="compact"
                    onclick={() => openEraseBioDialog(report)}
                    disabled={processingId === report.id}
                    title={m.moderation_erase_bio_hint()}
                  >
                    <Eraser size={13} />
                    {m.moderation_effacer_bio()}
                  </Button>
                {/if}
              </div>
              {#if report.contentType === 'post'}
                <div class="flex flex-wrap items-center gap-2">
                  <Button
                    requiresServer
                    variant="secondary"
                    size="compact"
                    onclick={() => askForReport('hide', report)}
                    disabled={processingId === report.id}
                  >
                    <EyeOff size={13} />
                    {m.moderation_masquer_post()}
                  </Button>
                  <Button
                    requiresServer
                    variant="danger-outline"
                    size="compact"
                    onclick={() => askForReport('delete-post', report)}
                    disabled={processingId === report.id}
                  >
                    <Trash2 size={13} />
                    {m.moderation_supprimer_post()}
                  </Button>
                </div>
              {:else if report.contentType === 'nickname' && report.contentPreview}
                <Button
                  requiresServer
                  variant="danger-outline"
                  size="compact"
                  onclick={() => handleClearNickname(report)}
                  disabled={processingId === report.id}
                >
                  <Trash2 size={13} />
                  {m.moderation_clear_nickname()}
                </Button>
              {:else if report.contentType === 'comment'}
                <Button
                  requiresServer
                  variant="danger-outline"
                  size="compact"
                  onclick={() => askForReport('delete-comment', report)}
                  disabled={processingId === report.id}
                >
                  <Trash2 size={13} />
                  {m.moderation_supprimer_commentaire()}
                </Button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}

    <!-- Resolved reports -->
    {#if resolvedReports.length > 0}
      <h2 class="text-text-muted mb-3 text-sm font-bold">
        {m.moderation_resolved_header_label({ count: resolvedReports.length })}
      </h2>
      <div class="space-y-2">
        {#each resolvedReports as report (report.id)}
          <div class="border-cn-border bg-cn-surface flex items-center gap-3 rounded-xl border p-3">
            <span
              class="text-2xs shrink-0 rounded-full px-2 py-0.5 font-bold {statusClass[
                report.status
              ]}"
            >
              {statusLabel[report.status]}
            </span>
            <span class="text-text-muted text-xs">
              {contentTypeLabel[report.contentType]} · {reasonLabel[report.reason] ?? report.reason}
            </span>
            {#if report.contentType === 'live' && report.live}
              <span class="text-text-muted text-2xs">
                {liveStateLabel[report.live.state]}
              </span>
            {/if}
            {#if report.reportedUserId}
              <span class="text-text-muted hidden text-xs sm:inline">
                - {names[report.reportedUserId] ?? report.reportedUserId.slice(0, 8) + '…'}
              </span>
            {/if}
            {#if report.contentType === 'post'}
              <Button
                variant="bare"
                type="button"
                onclick={() => openPostPreview(report.contentId)}
                class="text-accent-text text-2xs flex shrink-0 items-center gap-1 hover:underline"
                title={m.moderation_preview_post_label()}
              >
                <Eye size={11} />
              </Button>
              <a
                href="/posts/{report.contentId}"
                target="_blank"
                class="text-text-muted hover:text-text-muted text-2xs shrink-0"
                title={m.moderation_open_post_label()}
              >
                <ExternalLink size={11} />
              </a>
            {:else if report.contentType === 'comment' && report.postId}
              <a
                href="/posts/{report.postId}"
                target="_blank"
                class="text-text-muted hover:text-text-muted text-2xs shrink-0"
                title={m.moderation_open_post_short_label()}
              >
                <ExternalLink size={11} />
              </a>
            {:else if report.contentType === 'user'}
              <a
                href="/profile/{report.contentId}"
                target="_blank"
                class="text-text-muted hover:text-text-muted text-2xs shrink-0"
                title={m.moderation_open_profile_label()}
              >
                <ExternalLink size={11} />
              </a>
            {/if}
            <span class="text-text-muted text-2xs ml-auto shrink-0">
              {formatDate(report.createdAt)}
            </span>
          </div>
        {/each}
      </div>
    {/if}
  {/if}
{/if}

<!-- ── Hidden posts tab ───────────────────────────────────────────────────── -->
{#if tab === 'hidden'}
  {#if loadingHidden}
    <div class="space-y-3">
      {#each { length: 3 } as _, i (i)}
        <div
          data-loading-skeleton
          class="border-cn-border bg-cn-surface animate-pulse space-y-2 rounded-2xl border p-5"
        >
          <div class="bg-cn-border/60 h-3 w-1/2 rounded"></div>
          <div class="bg-cn-border/40 h-3 w-full rounded"></div>
          <div class="bg-cn-border/30 h-3 w-3/4 rounded"></div>
        </div>
      {/each}
    </div>
  {:else if hiddenPosts.length === 0}
    <div class="text-text-muted py-16 text-center">
      <EyeOff size={40} class="mx-auto mb-3 opacity-30" />
      <p class="font-medium">{m.moderation_no_hidden()}</p>
      <p class="mt-1 text-sm">
        {m.moderation_auto_hide_hint()}
      </p>
    </div>
  {:else}
    <p class="text-text-muted mb-4 text-xs">
      {m.moderation_hidden_desc()}
    </p>
    <div class="space-y-3">
      {#each hiddenPosts as post (post.id)}
        <div
          class="rounded-2xl border border-orange-200 bg-orange-50/50 p-4 shadow-sm dark:border-orange-900/40 dark:bg-orange-950/20"
        >
          <!-- Meta -->
          <div class="mb-2 flex flex-wrap items-center gap-2">
            <!--
              THE INSTITUTION SPEAKS FIRST (principes: an institution's word is the institution's):
              an association's post names the association - its name and logo as the database holds
              them - and the person who wrote it comes second. The generic label stays only for a
              row whose association the server could not name.
            -->
            {#if post.associationId}
              <div class="flex items-center gap-1.5" data-hidden-association>
                {#if post.associationName}
                  <AssociationAvatar
                    id={post.associationId}
                    name={post.associationName}
                    logoUrl={post.associationLogoUrl}
                    size="sm"
                    shape="circle"
                  />
                  <span class="text-text-main text-xs font-semibold">{post.associationName}</span>
                {:else}
                  <span class="text-text-muted text-xs italic">
                    {m.moderation_association_post_label()}
                  </span>
                {/if}
              </div>
            {/if}
            {#if post.authorId}
              <div class="flex items-center gap-1.5" data-hidden-author>
                <Avatar userId={post.authorId} size="xs" />
                <span
                  class={post.associationId
                    ? 'text-text-muted text-xs'
                    : 'text-text-main text-xs font-medium'}
                >
                  {names[post.authorId] ?? post.authorId.slice(0, 8) + '…'}
                </span>
              </div>
            {:else if !post.associationId}
              <span class="text-text-muted text-xs italic">
                {m.moderation_association_post_label()}
              </span>
            {/if}
            <span class="text-text-muted text-2xs ml-auto">{formatDate(post.createdAt)}</span>
          </div>

          <!-- Excerpt -->
          <Button
            variant="bare"
            type="button"
            onclick={() => openPostPreview(post.id)}
            class="text-text-main mb-3 w-full text-left text-sm leading-relaxed transition-opacity hover:opacity-90"
            title={m.moderation_preview_full_short_label()}
          >
            {excerpt(post.markdown)}
          </Button>

          <!-- Report count + ID -->
          <div class="mb-3 flex items-center gap-2">
            <span class="bg-red-err/20 text-red-err text-2xs rounded-full px-2 py-0.5 font-bold">
              {m.moderation_pending_reports_count_label({ count: post.pendingReportCount })}
            </span>
            <Button
              variant="bare"
              onclick={() => void copyId(post.id)}
              class="text-text-muted hover:text-text-muted text-2xs flex items-center gap-1 font-mono transition-colors"
              title={m.admin_copy_id_label()}
            >
              {post.id.slice(0, 12)}…
              <Copy size={10} />
            </Button>
          </div>

          <!-- Actions -->
          <div
            class="flex items-center gap-2 border-t border-orange-200/60 pt-2 dark:border-orange-900/30"
          >
            <Button
              requiresServer
              variant="secondary"
              size="compact"
              onclick={() => openPostPreview(post.id)}
              title={m.moderation_preview_full_label()}
            >
              <Eye size={13} />
              {m.moderation_apercu()}
            </Button>
            <Button
              requiresServer
              variant="secondary"
              size="compact"
              onclick={() => handleRestore(post.id)}
              disabled={processingId === post.id}
              title={m.moderation_restore_hint()}
            >
              {m.moderation_restaurer()}
            </Button>
            {#if post.authorId && post.canMuteAuthor === true}
              <Button
                requiresServer
                variant="danger-outline"
                size="compact"
                onclick={() =>
                  askActReason({
                    kind: 'delete-mute-hidden',
                    contentId: post.id,
                    authorId: post.authorId!,
                  })}
                disabled={processingId === post.id}
                title={m.moderation_delete_mute_hint()}
              >
                <UserX size={13} />
                {m.moderation_supprimer_muter()}
              </Button>
            {/if}
            <Button
              requiresServer
              variant="danger-outline"
              size="compact"
              class="ml-auto"
              onclick={() => askActReason({ kind: 'delete-hidden', contentId: post.id })}
              disabled={processingId === post.id}
              title={m.moderation_delete_permanently_hint()}
            >
              <Trash2 size={13} />
              {m.common_delete_button()}
            </Button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
{/if}

<!-- ── Muted users tab ────────────────────────────────────────────────────── -->
{#if tab === 'muted'}
  {#if loadingMuted}
    <div class="space-y-3">
      {#each { length: 3 } as _, i (i)}
        <div
          data-loading-skeleton
          class="border-cn-border bg-cn-surface animate-pulse space-y-2 rounded-2xl border p-5"
        >
          <div class="bg-cn-border/60 h-3 w-2/3 rounded"></div>
        </div>
      {/each}
    </div>
  {:else if mutedUsers.length === 0}
    <div class="text-text-muted py-16 text-center">
      <UserCheck size={40} class="mx-auto mb-3 opacity-30" />
      <p class="font-medium">{m.moderation_no_muted()}</p>
    </div>
  {:else}
    <div class="space-y-3">
      {#each mutedUsers as user (user.userId)}
        <div
          class="border-cn-border bg-cn-surface flex items-start gap-3 rounded-2xl border p-4 shadow-sm"
        >
          <div class="mt-0.5 shrink-0"><Avatar userId={user.userId} size="sm" /></div>
          <div class="min-w-0 flex-1">
            <p class="text-text-main text-sm font-medium">
              {names[user.userId] ?? user.userId}
            </p>
            <p class="text-text-muted text-2xs font-mono">{user.userId.slice(0, 16)}…</p>
            {#if user.mutedReason}
              <p class="text-text-muted mt-0.5 text-xs italic">"{user.mutedReason}"</p>
            {/if}
            {#if user.mutedAt}
              <p class="text-text-muted text-2xs mt-1">
                {m.moderation_muted_on_label({ date: formatDate(user.mutedAt) })}
                {#if user.mutedBy}
                  {m.moderation_muted_by_label({
                    name: names[user.mutedBy] ?? user.mutedBy.slice(0, 8) + '…',
                  })}
                {/if}
              </p>
            {/if}
          </div>
          <Button
            requiresServer
            variant="secondary"
            size="compact"
            onclick={() => handleUnmute(user.userId)}
            disabled={processingId === user.userId}
          >
            <UserCheck size={14} />
            {m.moderation_demuter()}
          </Button>
        </div>
      {/each}
    </div>
  {/if}
{/if}

<!-- ── Withdrawn broadcasters tab (no report needed: the lift's door) ────────── -->
{#if tab === 'withdrawn'}
  {#if withdrawnError}
    <div class="bg-red-err/10 text-red-err border-red-err/30 mb-6 rounded-xl border p-4 text-sm">
      {withdrawnError}
    </div>
  {/if}
  <ModerationWithdrawnList
    rows={withdrawn}
    loading={loadingWithdrawn}
    {formatDate}
    reasonLabel={(code) => reasonLabel[code] ?? code}
    onLifted={handleLiveLifted}
  />
{/if}

{#if tab === 'journal'}
  {#if journalError}
    <div class="bg-red-err/10 text-red-err border-red-err/30 mb-6 rounded-xl border p-4 text-sm">
      {journalError}
    </div>
  {/if}
  <ModerationJournalList
    rows={journal}
    loading={loadingJournal}
    hasMore={journalHasMore}
    {formatDate}
    onMore={() => void loadJournal(true)}
  />
{/if}

{#if tab === 'pins' && showPinsTab}
  <ModerationPinsList />
{/if}

<ModerationPostPreviewModal open={previewOpen} postId={previewPostId} onClose={closePostPreview} />

<ModerationMuteDialog
  open={muteDialogOpen}
  targetLabel={muteDialogTarget?.displayName ?? ''}
  loading={muteDialogLoading}
  onClose={closeMuteDialog}
  onConfirm={confirmMuteDialog}
/>

<ModerationActReasonDialog
  open={actReasonTarget !== null}
  title={actReasonTarget?.kind === 'hide'
    ? m.moderation_act_reason_hide_title()
    : actReasonTarget?.kind === 'delete-comment'
      ? m.moderation_act_reason_delete_comment_title()
      : m.moderation_act_reason_delete_post_title()}
  description={actReasonTarget?.kind === 'hide'
    ? ''
    : actReasonTarget?.kind === 'delete-mute-hidden'
      ? m.moderation_delete_mute_hint()
      : actReasonTarget?.kind === 'delete-comment'
        ? m.moderation_delete_comment_confirm()
        : m.moderation_delete_post_confirm()}
  confirmLabel={actReasonTarget?.kind === 'hide'
    ? m.moderation_act_reason_hide_confirm()
    : m.common_delete_button()}
  danger={actReasonTarget !== null && actReasonTarget.kind !== 'hide'}
  error={actReasonError}
  loading={actReasonLoading}
  onClose={closeActReason}
  onConfirm={confirmActReason}
/>

<ModerationEraseBioDialog
  open={eraseBioOpen}
  targetLabel={eraseBioTarget?.displayName ?? ''}
  loading={eraseBioLoading}
  onClose={closeEraseBioDialog}
  onConfirm={confirmEraseBio}
/>
