<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { intlLocale } from '$lib/utils/intlLocale';
  import {
    getPost,
    pinPost as pinPostApi,
    unpinPost as unpinPostApi,
    unmaskPost as unmaskPostApi,
    unrepublishPost as unrepublishPostApi,
    setPostRepostConsent,
    type PostEntity,
    type PostComment,
    type PinSpace,
    type Poll,
  } from '$lib/posts/api';
  import { Log } from '$lib/utils/Log';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import { withdrawProposal } from '$lib/proposals/api';
  import { isStillScheduled } from '$lib/posts/scheduledDue';
  import { pendingRequests } from '$lib/posts/republication';
  import { deletePostAfterConfirm } from '$lib/posts/postDeletion';
  import { describeModerationRefusal } from '$lib/moderation/moderationRefusal';
  import type { ReportReason } from '$lib/moderation/reasons';
  import ReportReasonDialog from '$lib/components/moderation/ReportReasonDialog.svelte';
  import { reportComment, reportPost } from '$lib/posts/reportComment';
  import {
    PostCommentThread,
    onPostComments,
    type CommentOutcome,
  } from '$lib/posts/postCommentThread.svelte';
  import type { CommentIdentity } from '$lib/posts/postIdentity';
  import { applyCommentChange, commentCountOf } from '$lib/posts/commentChange';
  import {
    DOUBLE_TAP_REACTION,
    onPostReactions,
    reactionRefusedLocally,
    toggledReactions,
  } from '$lib/posts/postReaction';
  import { applyOwedCommentsToPost, commentWritesOwed } from '$lib/posts/commentWritesOwed';
  import {
    applyOwedToPost,
    onPostPolls,
    postWritesOwed,
    tapPostReaction,
    tapPostVote,
  } from '$lib/posts/postSetWritesOwed';
  import {
    applyOwedEditToPost,
    isPostDeleteOwed,
    postEditOwed,
  } from '$lib/posts/postChangeWritesOwed';
  import { connectivity } from '$lib/stores/connectivity.svelte';
  import { doubleTapLike } from '$lib/actions/doubleTapLike';
  import { shownPost } from '$lib/actions/shownPost';
  import { seenPostsStore } from '$lib/posts/seenPosts.svelte';
  import type { Point } from '$lib/utils/viewerGestures';
  import DoubleTapHeart from './DoubleTapHeart.svelte';
  import { applyPostPollVote, nextPollSelection, pollDeadlinePassed } from '$lib/posts/pollVote';
  import { pollDeadlineClock } from '$lib/posts/pollDeadline.svelte';
  import { publishFailureMessage } from '$lib/posts/publishFailure';
  import { PostCardLedger, servedAt } from '$lib/posts/postCardSync';
  import { formSummaryOf } from '$lib/forms/formSummaries';
  import { attachedFormSources, attachedFormsLoader } from '$lib/posts/attachedForms.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import PostHeader from './PostHeader.svelte';
  import PostContent from './PostContent.svelte';
  import PostActions from './PostActions.svelte';
  import ReactionsDisplay from './ReactionsDisplay.svelte';
  import PostPolls from './PostPolls.svelte';
  import PostComments from './PostComments.svelte';
  import CommentsPreview from './CommentsPreview.svelte';
  import PostCommentsSheet from './PostCommentsSheet.svelte';
  import PostActionsMenu from './PostActionsMenu.svelte';
  import PostFeedback from './PostFeedback.svelte';
  import EditPostForm from './EditPostForm.svelte';
  import type { PreparedPicture } from '$lib/posts/commentPicture';
  import { showToast } from '$lib/stores/toast.svelte';
  import { onPostEdited } from '$lib/posts/postEdit';
  import { hasQueuedEdit } from '$lib/posts/publishQueue/publishQueue.svelte';
  import RepublishDialog from './RepublishDialog.svelte';
  import { Clock } from '@lucide/svelte';
  import { isReplay } from '$lib/live/replayTimeline';
  import { replaysAvailable } from '$lib/live/replayAvailability';
  import { untrack } from 'svelte';
  import { REACTIONS, reactionCountsOf } from '$lib/posts/reactions';
  import { m } from '$lib/paraglide/messages';
  import { pendingRingStyle } from '$lib/calendar/feedEvents';

  /**
   * Props for the PostCard component.
   * The card is self-contained: it manages its own local copy of the post
   * and updates it optimistically after each user interaction.
   */
  interface Props {
    /**
     * The post data to render. The card keeps a local copy; a NEW row object replaces it, field by
     * field, through `PostCardLedger` (a field this card wrote more recently is kept).
     */
    post: PostEntity;
    /** ID of the authenticated user, used to gate edit/delete/reaction controls. */
    currentUserId: string;
    /** Called after a full list refresh is needed (e.g. after delete from the parent). */
    onRefresh?: () => void;
    /** Called immediately after the post has been deleted so the parent can remove the card. */
    onDelete?: () => void;
    /**
     * Whether the comment SHEET starts open.
     *
     * FALSE IN A FEED, AND ON A POST'S OWN PAGE UNLESS THE READER CAME FOR A COMMENT. The card draws
     * only a one-comment preview (`CommentsPreview`); the thread is read and written in a sheet
     * (`PostCommentsSheet`), which opens on a tap - or at once when a notification named a comment
     * (`focusCommentId`), where the thread is what the reader came for.
     */
    commentsOpen?: boolean;
    /** The comment a notification tap opened this post at: scrolled to and marked once drawn. */
    focusCommentId?: string;
    /**
     * How many times the route was navigated to (the page's `afterNavigate`): a push naming the SAME
     * comment again changes no URL, so the count is what makes it an event. 0 when the caller has none.
     */
    focusNonce?: number;
    /**
     * THE POST IS SCHEDULED AND NOT YET PUBLISHED (owner, 2026-11-13): drawn for its editors only, in
     * the "not final" style of a proposed event (dimmed, dashed ring) with its publication date.
     * What needs readers is HIDDEN, not disabled - reactions, the comment preview and the share and
     * pin, report and republish entries - because nobody can react to, read or share a post before
     * it exists; the menu keeps "Modifier" and "Supprimer".
     */
    scheduled?: boolean;
    /** After an edit was saved: the strip re-reads the post's schedule (moved, or published now). */
    onEdited?: (post: PostEntity) => void;
    /**
     * Show the post's whole text, with no "Voir plus" - the post's own page (owner inventory,
     * 2026-11-26: it still clamped at 8 lines). A feed keeps the fold.
     */
    fullContent?: boolean;
  }

  let {
    post: postProp,
    currentUserId,
    onRefresh: _onRefresh,
    onDelete,
    commentsOpen = false,
    focusCommentId,
    focusNonce = 0,
    scheduled: scheduledProp = false,
    onEdited,
    fullContent = false,
  }: Props = $props();

  // Local mutable copy - updated directly after interactions to avoid a full list reload.
  let localPost = $state.raw<PostEntity>(untrack(() => ({ ...postProp })));

  /**
   * Scheduled by the caller (the strip) OR by the post itself: its `scheduledAt` still ahead, so a
   * deep link to one (its author opening it) is drawn and gated like the strip (owner, 2026-11-19).
   */
  const scheduled = $derived(scheduledProp || isStillScheduled(localPost, Date.now()));

  /**
   * THE CARD WAS DISPLAYED (most of it on screen, or opened on its own page): this device records it,
   * so a campus trend for this post later shows no banner and no bell row (owner, 2026-11-24, "Verif
   * sur l'appareil"; `seenPosts.ts`). Nothing leaves the device. A scheduled post is for its editors
   * and can never be announced as a trend, so it is not recorded.
   */
  function noteDisplayed(): void {
    if (scheduled) return;
    seenPostsStore.note(localPost.id, localPost.publishedAt);
  }

  /**
   * This card's writes, and the rule deciding what a new served row may replace.
   *
   * A NEW ROW FROM THE PARENT REPLACES THE COPY (`PostCardLedger.adopt`). The copy used to be taken
   * once, so a card drawn from the feed's stored page kept no rights and `canVote: false` for the
   * whole session after the server's page replaced its row - the keyed list keeps the card (review
   * of #1896). A field a write of this card still carries, or answered AFTER the row's read was
   * issued, is kept: a feed GET sent before a tap can land after the tap's own POST answered. A row
   * keeps its identity while the parent only re-slices or filters its list (Svelte's proxies), so
   * only a real answer is adopted. EVERY WRITE BELOW GOES THROUGH THE LEDGER.
   */
  const ledger = new PostCardLedger(untrack(() => postProp));
  $effect.pre(() => {
    const served = postProp;
    if (served === ledger.served) return;
    const before = untrack(() => localPost);
    const adopted = ledger.adopt(before, served);
    // The reader had read older pages of the thread, and the row just adopted carries only the
    // newest few: keep the older rows, so the thread stays as long as they made it.
    localPost = thread.hasPages ? thread.keepHeld(before, adopted) : adopted;
  });

  let actionMessage = $state('');
  let errorMessage = $state('');
  let editingPost = $state(false);
  let selectedOptions = $state<string[]>([]);

  /**
   * The instant this card's deadlines are judged against - see {@link pollDeadlineClock}.
   *
   * It exists because the old spelling read `Date.now()` during render, which is not reactive: a
   * deadline arriving while the card was on screen flipped nothing until an unrelated redraw.
   */
  const deadlineClock = pollDeadlineClock(() => localPost.polls ?? []);

  /**
   * Whether a poll has closed - ONE spelling, read by the renderer and by the tap handler.
   *
   * A post poll's deadline is a date its author picked, hours or days out, so comparing it to this
   * browser's clock is sound; a channel poll's is not, which is why `PostPolls` takes this as a
   * prop rather than deciding for every caller (COMM-15).
   */
  function pollIsOver(poll: Poll): boolean {
    return pollDeadlinePassed(poll.endsAt, deadlineClock.at);
  }

  /**
   * This reader's selection WITHIN one poll.
   *
   * `selectedOptions` is flat across every poll on the card, which was invisible while a post
   * could only carry one: a tap on a single-choice poll replaced the whole array, so it cleared
   * the reader's answer to the poll next to it, and `submitVote` then sent that poll's ids to
   * THIS poll's endpoint. A cap makes the same confusion arithmetic - "two answers max" counting
   * answers given elsewhere - so the split is stated here once.
   */
  function selectionIn(poll: Poll): string[] {
    const ids = new Set(poll.options.map((o) => o.id));
    return selectedOptions.filter((id) => ids.has(id));
  }
  // Sync selectedOptions from the card's polls - not the prop's: a served row older than this
  // reader's last vote is not adopted for the polls, and the selection must say what the tally says.
  const localPolls = $derived(localPost.polls);
  $effect(() => {
    const serverVotes = (localPolls ?? []).flatMap((p) => p.votesByUser?.[currentUserId] ?? []);
    if (serverVotes.length > 0) {
      selectedOptions = serverVotes;
    }
  });
  let commentText = $state('');
  /** Why the last comment did not go, said beside the box (it was the card's bottom banner). */
  let commentError = $state('');
  // `untrack` states what the prop IS: an initial value, read once. The card owns the open/closed
  // state from then on - a parent that flipped the prop later would otherwise fight the reader's
  // own taps on the comment button.
  let commentsSheetOpen = $state(untrack(() => commentsOpen));
  /** The sheet opens with the caret in its box: the "write a comment" tap, or the icon on an empty thread. */
  let sheetWrite = $state(false);

  function openCommentsSheet(opts: { write: boolean }) {
    sheetWrite = opts.write;
    commentsSheetOpen = true;
  }

  /**
   * A NEW `focusCommentId` ON A CARD ALREADY DRAWN is a notification link to the route on screen
   * (same post, another `?comment=`): the page does not remount, so the sheet's initial state is no
   * longer the answer. The sheet opens on the thread, and when the named comment is not in what the
   * card holds (a reply that arrived after the post was read) the post is read again, so the row
   * exists to be scrolled to and ringed (`PostComments` acts once the row is there). The value the
   * card mounted with is the initial state's business, not this effect's.
   */
  let lastFocusSeen = untrack(() => `${focusCommentId}#${focusNonce}`);
  $effect(() => {
    const id = focusCommentId;
    // The key is the id AND the arrival count: the same `?comment=` pushed again after the reader
    // closed the sheet changes no URL, only the count, and must open it again.
    const key = `${id}#${focusNonce}`;
    if (key === lastFocusSeen) return;
    lastFocusSeen = key;
    if (!id) return;
    untrack(() => {
      Log.d('PostCard.focus', `${localPost.id}: comment ${id.slice(0, 8)} named while open`);
      openCommentsSheet({ write: false });
      if ((localPost.comments ?? []).some((c) => c.id === id)) return;
      Log.d('PostCard.focus', `comment ${id.slice(0, 8)} not held - reading the post again`);
      void getPost(localPost.id)
        .then((fresh) => {
          localPost = ledger.mergeRead(localPost, fresh, servedAt(fresh));
        })
        .catch((err: unknown) =>
          Log.d('PostCard.focus', `re-read for comment ${id.slice(0, 8)} failed: ${String(err)}`)
        );
    });
  });
  /**
   * The comment writes (`posts/postCommentThread.svelte.ts`), shared with the reel viewer's comments
   * sheet: this card lends its copy of the post, its ledger and its inline line. Its `pending` set
   * is handed to `PostComments`, which withholds every control naming a local id to the server.
   */
  const thread = new PostCommentThread({
    userId: () => currentUserId,
    read: () => localPost,
    write: (next) => (localPost = next),
    // The count moves with the rows, so a write declares both: a read issued before it must not
    // bring back the count of a thread it no longer describes.
    begin: () => void ledger.begin(['comments', 'commentCount']),
    end: () => ledger.end(['comments', 'commentCount']),
    answered: () => ledger.answered(['comments', 'commentCount']),
    // Every refusal this thread raises is about the comment box, so it is said THERE.
    fail: (message) => (commentError = message),
  });
  let showReactionPicker = $state(false);

  // Server-answered, per reader and per control. Never re-derived here: an association post carries
  // no `authorId` for most readers (and belongs to the association, not its writer), and nothing in
  // a post says whether its reader moderates.
  const canManage = $derived(localPost.canManage === true);
  // The pencil is the author's alone (2026-11-02). An absent `canEdit` is no pencil, never the bin's
  // `canManage`: a fallback there would give a moderator back the power the server refuses.
  /**
   * A LIVE REPLAY (owner, 2026-11-09) is edited by its caption alone, as a reel, but is neither reposted nor republished: it is the
   * live's own three days, not a post another feed carries (the server refuses it with a typed
   * `POST_REPLAY_NOT_REPOSTABLE`; the menu never offers what it refuses). And with lives compiled
   * out a replay left in a cache is not drawn at all.
   */
  const replay = $derived(isReplay(localPost));
  const replayHidden = $derived(replay && !replaysAvailable());
  const canEdit = $derived(localPost.canEdit === true);
  const canPin = $derived(localPost.canPin === true);
  const canReport = $derived(localPost.canReport === true);
  const canUnmaskAnonymous = $derived(localPost.canUnmaskAnonymous === true);

  let userReaction = $derived((localPost.reactions ?? {})[currentUserId] ?? null);
  let reactionCounts = $derived(reactionCountsOf(localPost));
  // The server's answer (owner, 2026-11-04): false for a named reader whose only door is a read
  // grant with "voit les commentaires" off. No comment control is drawn then - no button, no count,
  // no preview, no thread - and the reaction badges are a tally with no "who reacted".
  const canSeeComments = $derived(localPost.canSeeComments !== false);
  // The server's answer (2026-11-14): false only for a platform admin shown the post by the
  // moderation read outside their own audience. They read it to moderate; no reaction or comment
  // control is drawn, since the server would refuse it. Absent is true (an older server).
  const participates = $derived(localPost.canParticipate !== false);
  // The server's answer (decision 9 of the moderation authority): false for a MUTED account, whose
  // comment like is refused. The heart is drawn disabled; absent is true (an older server).
  const canLikeComments = $derived(localPost.canLikeComments !== false);
  let comments = $derived<PostComment[]>(localPost.comments ?? []);
  let topLevelComments = $derived(comments.filter((c) => !c.parentId));

  // Each attached form read once and drawn once, keyed by form (`attachedFormsLoader`).
  const attachedForms = attachedFormsLoader(() => attachedFormSources(localPost), {
    readSummary: formSummaryOf,
  });
  /** The forms in the post's order and those read so far, for `PostContent`'s card zone. */
  const attachedFormsView = $derived({
    ids: attachedFormSources(localPost).map((source) => source.id),
    infos: attachedForms.infos,
  });
  // Auto-clear error messages after 4 seconds.
  $effect(() => {
    if (errorMessage) {
      const timer = setTimeout(() => {
        errorMessage = '';
      }, 4000);
      return () => clearTimeout(timer);
    }
  });

  // Auto-clear success messages after 4 seconds.
  $effect(() => {
    if (actionMessage) {
      const timer = setTimeout(() => {
        actionMessage = '';
      }, 4000);
      return () => clearTimeout(timer);
    }
  });

  /**
   * Handles a click on a poll option.
   * Single-choice: toggles the selection and immediately submits (click = vote, click again = remove).
   * Multiple-choice: toggles selection only; user submits manually with the "Voter" button.
   *
   * WHAT A TAP PRODUCES IS `nextPollSelection`, not an `if` written here: the cap has an edge
   * (a tap on one option too many does nothing) that has to be testable without a component, and
   * the server refuses the same rule rather than trusting this one.
   */
  function handleVoteClick(poll: Poll, optionId: string) {
    // A closed poll is a fact this card holds. Sending the vote to find out would be answered with
    // a 400 since 2026-09-23, and before that it was RECORDED - which is why the buttons say so.
    if (pollIsOver(poll)) return;
    // The server said this reader may not vote (a read grant opens the post, never its poll).
    if (localPost.canVote === false) return;
    // An anonymous vote is final, so there is nothing left to select once it has been cast.
    if (poll.anonymous && poll.voted) return;
    const mine = selectionIn(poll);
    const others = selectedOptions.filter((id) => !mine.includes(id));
    selectedOptions = [...others, ...nextPollSelection(mine, optionId, poll)];
    // An anonymous single-choice vote is NOT sent on the tap: it cannot be taken back, so it waits
    // for the explicit button like a multiple-choice one.
    if (!poll.multipleChoice && !poll.anonymous) void submitVote(poll.id, true);
  }

  /** Submits this poll's selection to the API and updates the local vote counts on success. */
  async function submitVote(pollId: string, allowEmpty = false) {
    if (!currentUserId.trim()) {
      errorMessage = m.post_identifier_avant();
      return;
    }
    const poll = (localPost.polls ?? []).find((p) => p.id === pollId);
    if (!poll) return;
    // ONLY THIS POLL'S OPTIONS TRAVEL. `votePoll` replaces the reader's whole answer to the poll
    // it names, so an id belonging to another poll on the same card used to be written into its
    // `votesByUser` - a selection the server then handed back to every reader of that poll.
    const optionIds = selectionIn(poll);
    if (!allowEmpty && optionIds.length === 0) {
      errorMessage = m.post_sondage_selectionner();
      return;
    }
    // THE TALLY IS COMPLETE ON THIS DEVICE, so it moves on the tap rather than on the answer.
    // This ran AFTER votePoll came back: a reader on a bad link tapped an option and watched
    // nothing happen for seconds. The channel-poll path had already reached the other conclusion
    // (applyLocalVote, called before the server); applyPostPollVote is the same decision for the
    // post shape, and it is pure, so the rollback is the post we came in with.
    const previousPolls = localPost.polls;
    localPost = applyPostPollVote(localPost, pollId, currentUserId, optionIds);
    actionMessage = optionIds.length === 0 ? m.post_vote_retire() : m.post_vote_enregistre();
    const token = ledger.begin(['polls']);
    try {
      // ONE PATH: the answer is owed to the device first and attempted at once (postSetWritesOwed).
      const result = await tapPostVote(currentUserId, localPost.id, pollId, optionIds);
      if (result === 'pending') {
        actionMessage = m.post_vote_owed();
        errorMessage = '';
      } else if (result === 'dropped') {
        // The server refused it and said so (a toast): the polls go back to what it holds.
        localPost = ledger.rollback(localPost, 'polls', previousPolls, token);
        actionMessage = '';
      }
    } catch (err) {
      Log.d('PostCard.submitVote failed', err);
      // Only the polls go back, and to the newest served tally if one arrived meanwhile.
      localPost = ledger.rollback(localPost, 'polls', previousPolls, token);
      actionMessage = '';
      errorMessage = m.post_unable_to_vote();
    } finally {
      ledger.end(['polls']);
    }
  }

  /** Toggles a reaction on the post with an optimistic update. Rolls back the local state if the API call fails. */
  async function handleReaction(reactionType: string) {
    if (!currentUserId.trim()) return;

    // A MUTE ALREADY KNOWN REFUSES WITHOUT MOVING ANYTHING; one that is not known does not hold
    // the tap. The check used to be `await assertNotMuted()` placed FIRST, so the picker stayed
    // open and the tally stayed still until `GET /api/moderation/me/mute-status` answered - once
    // per five-minute window, on a link where that is seconds.
    if (reactionRefusedLocally()) {
      errorMessage = m.post_action_not_allowed();
      return;
    }

    // Optimistic update - apply immediately, roll back on error
    const prevReactions = { ...localPost.reactions };
    const { next, wasReacted } = toggledReactions(prevReactions, currentUserId, reactionType);
    localPost = { ...localPost, reactions: next };
    showReactionPicker = false;

    const token = ledger.begin(['reactions']);
    try {
      // Still never sent to a server certain to refuse it: when nothing is known, this asks -
      // behind a picker that has already closed and a tally that has already moved.
      // ONE PATH: the target state is owed to the device first and attempted at once
      // (postSetWritesOwed); the server's tally comes back through `onPostReactions` below.
      const result = await tapPostReaction(
        currentUserId,
        localPost.id,
        wasReacted ? null : reactionType
      );
      if (result === 'pending') {
        actionMessage = m.post_reaction_owed();
        errorMessage = '';
      } else if (result === 'dropped') {
        // Refused and told (a toast): back to what the server holds.
        localPost = ledger.rollback(localPost, 'reactions', prevReactions, token);
      }
    } catch (err) {
      // NOT ALWAYS MODERATION. `assertNotMuted()` ASKS the server, so a dropped radio used to tell
      // the reader they are restricted by moderation, which is false and is about them.
      // `publishFailureMessage` keeps that line for the refusal and says "could not reach the
      // server" for the transport.
      Log.d('handleReaction failed', err);
      localPost = ledger.rollback(localPost, 'reactions', prevReactions, token);
      errorMessage = publishFailureMessage(err, m.post_reaction_error());
    } finally {
      ledger.end(['reactions']);
    }
  }

  let hearts = $state<DoubleTapHeart | undefined>();

  /**
   * A DOUBLE TAP ON THE CARD LIKES THE POST, AND NEVER UNLIKES IT (user, 2026-10-19; `doubleTapLike`).
   * It is the reaction picker's own path - `handleReaction` with "J'aime" - so a mute, a refusal and
   * a lost radio end exactly as a tap on the heart does. A reader who has already reacted, with any
   * reaction, is shown the heart and nothing is sent: a double tap never replaces a chosen reaction.
   * The heart is drawn only once the post carries the reader's reaction - a refused tap wrote none.
   */
  function likeOnDoubleTap(at: Point) {
    if (!currentUserId.trim()) return;
    if (userReaction) {
      Log.d('PostCard.doubleTap', `${localPost.id}: already reacted, heart only`);
    } else {
      Log.d('PostCard.doubleTap', `${localPost.id}: like`);
      // The synchronous half of `handleReaction` has run when this returns: the tally has moved,
      // or the refusal is on screen.
      void handleReaction(DOUBLE_TAP_REACTION);
    }
    if ((localPost.reactions ?? {})[currentUserId]) hearts?.burst(at);
  }

  /**
   * A like given to this post in the reel viewer (`ReelViewer`), answered by the server: the card
   * takes it, so closing the viewer shows the heart that was just given.
   */
  const postId = $derived(localPost.id);
  $effect(() =>
    onPostReactions(postId, (served) => {
      ledger.answered(['reactions']);
      localPost = { ...localPost, ...served };
    })
  );

  $effect(() =>
    onPostPolls(postId, (polls) => {
      ledger.answered(['polls']);
      localPost = { ...localPost, polls };
    })
  );

  // A like or a vote tapped offline and not yet sent - maybe before a kill - is shown as the reader
  // left it, and said to be pending, instead of the server's older copy.
  $effect(() => {
    const id = postId;
    untrack(() => {
      // A delete taken offline (maybe before a kill) is as good as done: the card goes, as it did
      // when the author tapped, and the delete is sent at the next trigger.
      if (currentUserId && isPostDeleteOwed(currentUserId, id)) {
        Log.d('PostCard.owed', `${id}: a delete is owed - the card is taken off`);
        onDelete?.();
        return;
      }
      const owedEdit = currentUserId ? postEditOwed(currentUserId, id) : [];
      const owed = currentUserId ? postWritesOwed(currentUserId, id) : [];
      const owedComments = currentUserId ? commentWritesOwed(currentUserId, id) : [];
      if (owed.length === 0 && owedComments.length === 0 && owedEdit.length === 0) return;
      Log.d(
        'PostCard.owed',
        `${id}: ${owed.length + owedComments.length + owedEdit.length} owed write(s) laid over the copy`
      );
      localPost = applyOwedCommentsToPost(
        applyOwedToPost(applyOwedEditToPost(localPost, owedEdit), currentUserId, owed),
        currentUserId,
        owedComments
      );
      // The STATE is always the reader's. The "kept" note only when nothing can deliver it now: online
      // the session-start flush is already sending it, and saying "pending" would be a guess.
      if (connectivity.isOffline) {
        actionMessage =
          owed.length === 0 && owedComments.length === 0
            ? m.post_edit_owed()
            : owed.length === 0
              ? m.post_comment_owed()
              : owed.some((e) => e.kind === 'post-vote')
                ? m.post_vote_owed()
                : m.post_reaction_owed();
      }
    });
  });

  /** Enters edit mode (shows EditPostForm in place of PostContent). */
  function startEditPost() {
    // An edit still on its way (the publish queue) was built on the media the post held then: a
    // second one opened now would be built on the same stale list and could drop the first's media.
    if (hasQueuedEdit(localPost.id)) {
      Log.d('PostCard.startEditPost', `refused: an edit of ${localPost.id} is still queued`);
      showToast(m.post_edit_queued_pending(), 'info');
      return;
    }
    editingPost = true;
  }

  /**
   * The post as the server holds it after an edit - answered to the editor, or, for an edit the
   * publish queue sent, to every card showing the post (`postEdit.ts`).
   */
  function applyEdited(updated: PostEntity) {
    // Applied on the answer: a feed row read before it must not put the old text back. The
    // COMMENTS are not the edit's: an edit changes none, and the answer's list may be the feed's
    // first few where the card holds the expanded thread - so they are left as the card has them.
    const { comments: _notEdited, ...edited } = updated;
    ledger.answered(Object.keys(edited) as (keyof PostEntity)[]);
    localPost = { ...localPost, ...edited };
    onEdited?.(localPost);
  }

  /** Called by EditPostForm on successful save; merges the updated post and closes edit mode. */
  function onPostSaved(updated: PostEntity) {
    applyEdited(updated);
    editingPost = false;
  }

  // AN EDIT THAT ADDED MEDIA IS SENT BY THE QUEUE, after its editor closed: its answer arrives here.
  $effect(() =>
    onPostEdited(postId, (updated) => {
      Log.d('PostCard.onPostEdited', `the queue saved an edit of ${postId}`);
      applyEdited(updated);
    })
  );

  /**
   * Deletes the post once its author confirms ({@link deletePostAfterConfirm}), then calls onDelete
   * so the parent can remove the card from the list. A declined confirmation changes nothing.
   */
  async function handleDeletePost() {
    try {
      const outcome = await deletePostAfterConfirm(localPost.id);
      // Declined: nothing changed. Refused: the server said no and the handler told why.
      if (outcome === 'declined' || outcome === 'refused') return;
      if (outcome === 'pending') showToast(m.post_delete_owed(), 'info');
      onDelete?.();
    } catch (err) {
      Log.d('handleDeletePost failed', err);
      errorMessage = describeModerationRefusal(err) ?? m.post_unable_to_delete_post();
    }
  }

  /**
   * Posts a new comment (or reply), with an optional picture the publish queue sends. The box empties
   * when the row is shown (or the comment is queued), and gets the text back if the write failed and nothing was typed meanwhile.
   */
  async function handleAddComment(
    parentId?: string,
    picture?: PreparedPicture,
    identity?: CommentIdentity,
    replyToId?: string
  ): Promise<CommentOutcome> {
    const text = commentText.trim();
    if (!text && !picture) return 'refused';
    commentError = '';
    const outcome = await thread.send(
      text,
      parentId,
      picture,
      () => (commentText = ''),
      identity,
      replyToId
    );
    if (outcome === 'failed' && !commentText.trim()) commentText = text;
    return outcome;
  }

  /**
   * A write made on another surface showing this post (the reel viewer's comments sheet), applied
   * to THIS card's thread as a change (`posts/commentChange.ts`): closing the viewer shows the
   * comment just written there, and a card holding the whole thread keeps every row - the viewer's
   * copy is a feed row of the newest twenty, never a list to adopt.
   */
  $effect(() =>
    onPostComments(postId, (change, from) => {
      if (from === thread) return;
      Log.d('PostCard.onPostComments', `${change.kind} from another surface on ${postId}`);
      ledger.answered(['comments', 'commentCount']);
      // A removal made elsewhere must not come back with a page read before it answered.
      if (change.kind === 'remove') thread.noteRemoved(change.ids);
      localPost = applyCommentChange(localPost, change);
    })
  );

  /**
   * Pins the post in ONE space, or unpins it from it (WP-PIN), and takes that space's state from the
   * answer. `pinned` (shown pinned in the READER's own spaces) is left to the next read: the server
   * alone knows which spaces are the reader's, and the space acted on may not be one of them.
   */
  async function togglePin(space: PinSpace) {
    const unpin = space.state !== null;
    Log.d('PostCard.togglePin', `${unpin ? 'unpin' : 'pin'} ${localPost.id} in ${space.spaceId}`);
    try {
      const res = unpin
        ? await unpinPostApi(localPost.id, space.spaceId)
        : await pinPostApi(localPost.id, space.spaceId);
      ledger.answered(['pinSpaces']);
      localPost = {
        ...localPost,
        pinSpaces: (localPost.pinSpaces ?? []).map((s) =>
          s.spaceId === res.spaceId ? { ...s, state: res.state } : s
        ),
      };
      actionMessage = res.pinned ? m.post_epingle() : m.post_unpinned();
    } catch (err) {
      Log.d('PostCard.togglePin failed', err);
      errorMessage =
        refusalCode(err) === 'space_pin_limit'
          ? m.post_pin_limit_reached()
          : m.post_unable_to_toggle_pin();
    }
  }

  /** Clears the anonymous flag (moderator/admin only), revealing the author again. */
  async function unmaskAnonymous() {
    try {
      await unmaskPostApi(localPost.id);
      ledger.answered(['anonymous']);
      localPost = { ...localPost, anonymous: false };
      actionMessage = m.post_anonymous_removed();
    } catch (err) {
      Log.d('unmaskAnonymous failed', err);
      errorMessage = describeModerationRefusal(err) ?? m.post_unable_to_unmask();
    }
  }

  /** Which republication dialog is open (D38, and D38b's request to an author), or `null`. */
  let republishMode = $state<'republish' | 'propose' | 'request' | 'own' | null>(null);

  /**
   * The reader wrote this personal post: "Demander a republier" becomes "Republier en tant que..."
   * (D38b amended, 2026-11-29) - the same served gate and route, which republishes at once for its
   * author. A label, never a gate: the server alone says whether the entry shows.
   */
  const ownPersonalPost = $derived(
    !!currentUserId && !localPost.associationId && localPost.authorId === currentUserId
  );

  /**
   * Re-reads the post after a republication changed it. The "Republie par" line and the three
   * republication controls are all the server's answer, so the card asks again rather than
   * guessing which of them moved.
   */
  async function reloadAfterRepublication() {
    try {
      const fresh = await getPost(localPost.id);
      localPost = ledger.mergeRead(localPost, fresh, servedAt(fresh));
    } catch (err) {
      Log.d('PostCard', `post reload after republication failed: ${String(err)}`);
    }
  }

  /** An association withdraws its own republication (D38). */
  async function unrepublish(associationId: string) {
    try {
      await unrepublishPostApi(localPost.id, associationId);
      actionMessage = m.post_unrepublish_done();
      await reloadAfterRepublication();
    } catch (err) {
      Log.d('PostCard', `unrepublish ${associationId.slice(0, 8)} failed: ${String(err)}`);
      errorMessage = m.post_republish_error();
    }
  }

  /**
   * An association cancels the request it sent the author (D38b) while it still waits. A 409 means
   * the author answered first: the re-read shows that answer.
   */
  async function withdrawRequest(proposalId: string) {
    try {
      await withdrawProposal(proposalId);
      actionMessage = m.post_request_withdrawn();
    } catch (err) {
      Log.d('PostCard', `withdraw request ${proposalId.slice(0, 8)} failed: ${String(err)}`);
      errorMessage = m.post_republish_error();
    }
    await reloadAfterRepublication();
  }

  /**
   * WP-F6: the author flips this post's repost consent. The server answers what applies now (an
   * override "no" also removes the post's reposts), and the card re-reads itself from it.
   */
  async function setRepostConsent(allow: boolean) {
    try {
      await setPostRepostConsent(localPost.id, allow);
      actionMessage = allow
        ? m.post_repost_consent_allowed_toast()
        : m.post_repost_consent_forbidden_toast();
    } catch (err) {
      Log.d('PostCard', `repost consent of ${localPost.id.slice(0, 8)} failed: ${String(err)}`);
      errorMessage = m.post_repost_consent_error();
    }
    await reloadAfterRepublication();
  }

  /**
   * WP-F6: the author's "Republie par N personnes" sheet - loaded on its first opening, never with
   * the card, the way the menu loads its share sheet. Lives here, outside the menu, which unmounts
   * what it draws when it closes.
   */
  let RepostersSheet = $state<typeof import('./PostRepostersSheet.svelte').default | null>(null);
  let repostersOpen = $state(false);

  function openReposters() {
    import('./PostRepostersSheet.svelte')
      .then((mod) => {
        RepostersSheet = mod.default;
        repostersOpen = true;
      })
      .catch((e: unknown) => Log.d('PostCard', `the reposters sheet did not load: ${String(e)}`));
  }

  /** The requests of the reader's associations still waiting on the author, for the menu. */
  const waitingRequests = $derived(pendingRequests(localPost));

  /** The republishers this reader may withdraw, named for the menu. */
  const unrepublishAs = $derived(
    (localPost.republishedBy ?? []).filter((r) => (localPost.canUnrepublishAs ?? []).includes(r.id))
  );

  /** Whether the post's own report dialog is open. A comment's is keyed by the comment instead. */
  let reportingPost = $state(false);
  let reportSubmitting = $state(false);

  /** The comment awaiting a reason in the report dialog, or null when the dialog is closed. */
  let commentBeingReported = $state<PostComment | null>(null);

  /** Opens the reason dialog for a comment. Same four reasons a post offers. */
  function handleReportComment(commentId: string) {
    const comment = (localPost.comments ?? []).find((c) => c.id === commentId) ?? null;
    if (!comment) {
      Log.d('PostCard.handleReportComment', `unknown comment ${commentId}`);
      return;
    }
    commentBeingReported = comment;
  }

  /** Files the report for the comment currently in the dialog. */
  async function submitCommentReport(reason: ReportReason) {
    const comment = commentBeingReported;
    if (!comment) return;
    reportSubmitting = true;
    const outcome = await reportComment(comment, reason);
    if (outcome.ok) actionMessage = outcome.message;
    else errorMessage = outcome.message;
    reportSubmitting = false;
    commentBeingReported = null;
  }

  /**
   * Submits the chosen reason for the post itself, through the same dialog a comment uses, worded
   * by `reportPost` (filed, already filed, gone, or a failure SHOWN as one); the dialog closes.
   */
  async function submitReport(reason: ReportReason) {
    reportSubmitting = true;
    const outcome = await reportPost(localPost, reason);
    if (outcome.ok) actionMessage = outcome.message;
    else errorMessage = outcome.message;
    reportingPost = false;
    reportSubmitting = false;
  }
</script>

<!-- A DOUBLE TAP ANYWHERE ON THE POST LIKES IT (`doubleTapLike`): its text, its header's blank
     space, its picture or video, its poll's question. Not the action bar nor the comments
     (`data-no-double-tap`), and never a link, button, poll option or field inside it. Off while the
     post is being edited and for a reader who is not signed in. -->
{#if !replayHidden}
  <div
    class="relative mb-3"
    {@attach fromAction(doubleTapLike, () => ({
      onDoubleTap: likeOnDoubleTap,
      enabled: !editingPost && !scheduled && participates && currentUserId.trim() !== '',
    }))}
  >
    <DoubleTapHeart bind:this={hearts} />
    <!-- THE CARD STANDS OFF THE PAGE A LITTLE MORE (user, 2026-10-01, Mi 9T): `shadow-sm` at 5 %
       black on `--cn-bg` barely drew an edge in light mode, and in dark mode a `#121212` card on
       black was held by a 10 % hairline alone. A soft `shadow-md` lifts it in light. DARK HAS NO
       HAIRLINE ANY MORE (design audit vs Facebook, 2026-11-09): the 15 % edge of 2026-10-01 sat ON
       TOP of an 18-point lightness step (`#121212` on true black) that already separates the two,
       and Facebook's dark feed separates by lightness alone. The border stays as a TRANSPARENT one so
       the box does not change size. -->
    <!-- A SCHEDULED POST: the agenda's proposed-event vocabulary (`pendingRingStyle`, dimmed), whose ring
         is drawn by this wrapper so the card keeps its own border. -->
    <div
      class={scheduled ? 'rounded-3xl opacity-80' : ''}
      style={scheduled ? pendingRingStyle('var(--color-accent)') : undefined}
      data-scheduled-post={scheduled ? 'true' : undefined}
      {@attach fromAction(shownPost, () => ({ onshown: noteDisplayed }))}
    >
      <Card
        class="group/card bg-cn-card border border-black/5 p-0! shadow-md shadow-black/8 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-xl dark:border-transparent dark:shadow-none"
      >
        <!--
      THE MENU SHARES THE HEADER'S LINE; FIVE BUTTONS USED TO FLOAT OVER IT.
      This was `<div class="relative">` with the action row absolutely positioned `top-3 right-3` on
      top of `PostHeader`, whose name column is `flex-1` and therefore ran the full width of the card
      - underneath the buttons. Measured on A1 (Mi 9T, 436 x 945 CSS px) on 2026-09-14: the share
      icon's box (x 187-201) sat inside the association link "BDE - Bureau des Eleves" (x 83-229),
      14 x 8 px of overlap, on EVERY card in the feed. The `truncate` on that column could not help -
      it truncates at the column's width, and the column extended to the card's edge.

      Laying the row out beside the header instead fixed the overlap and exposed the real defect: the
      five 44 px targets then took 248 px of a 403 px card and the name was cut to "BDE - Bu...". The
      count is what was wrong, so `PostActionsMenu` collapses them into one overflow button and the
      name gets the rest - at every width, for every reader, whether they may do one thing or five.
    -->
        <div class="flex items-start">
          <PostHeader post={localPost} />
          <PostActionsMenu
            pinSpaces={localPost.pinSpaces ?? []}
            {canManage}
            {canEdit}
            canPin={canPin && !scheduled}
            canReport={canReport && !scheduled}
            canUnmaskAnonymous={canUnmaskAnonymous && !scheduled}
            isLoggedIn={!!currentUserId}
            onTogglePin={togglePin}
            onStartEdit={startEditPost}
            onDelete={handleDeletePost}
            onReport={() => (reportingPost = true)}
            onUnmaskAnonymous={unmaskAnonymous}
            postId={localPost.id}
            canRepublish={localPost.canRepublish === true && !replay && !scheduled}
            canProposeRepublication={
              localPost.canProposeRepublication === true && !replay && !scheduled
            }
            {unrepublishAs}
            onRepublish={() => (republishMode = 'republish')}
            onProposeRepublication={() => (republishMode = 'propose')}
            onUnrepublish={unrepublish}
            canRequestRepublication={
              localPost.canRequestRepublication === true && !replay && !scheduled
            }
            pendingRequests={waitingRequests}
            ownPost={ownPersonalPost}
            onRequestRepublication={() => (republishMode = ownPersonalPost ? 'own' : 'request')}
            onWithdrawRequest={withdrawRequest}
            canRepost={localPost.canRepost === true && !replay && !scheduled}
            repostedByMe={localPost.repostedByMe === true}
            onRepostChange={() => void reloadAfterRepublication()}
            repostsAllowed={replay ? undefined : localPost.repostConsent?.effective}
            onSetRepostConsent={(allow) => void setRepostConsent(allow)}
            reposterCount={localPost.repostCount ?? 0}
            onShowReposters={openReposters}
          />
        </div>

        {#if RepostersSheet}
          <RepostersSheet
            open={repostersOpen}
            postId={localPost.id}
            onClose={() => (repostersOpen = false)}
            onRemoved={() => void reloadAfterRepublication()}
          />
        {/if}

        {#if scheduled && localPost.scheduledAt}
          <p class="text-accent-text flex items-center gap-1.5 px-4 pb-3 text-xs font-bold">
            <Clock size={14} class="shrink-0" />
            {m.post_scheduled_on_label({
              date: new Date(localPost.scheduledAt).toLocaleString(intlLocale(), {
                dateStyle: 'short',
                timeStyle: 'short',
              }),
            })}
          </p>
        {/if}

        {#if editingPost}
          <div class="px-4 pb-4">
            <EditPostForm
              post={localPost}
              onSaved={onPostSaved}
              onQueued={() => (editingPost = false)}
              onCancel={() => (editingPost = false)}
            />
          </div>
        {:else}
          <!-- Text, media, then the card zone (event, forms, files, links): `PostContent`. The
               poll follows it, then the action bar - one fixed order (owner, 2026-11-15). -->
          <PostContent
            post={localPost}
            {fullContent}
            likerId={currentUserId.trim() || undefined}
            attachedForms={attachedFormsView}
          />
        {/if}

        <!--
      A post poll's deadline is a date its author picked, hours or days out, so comparing it to this
      clock is sound - and stating that here is the point: the renderer no longer decides for callers
      whose deadline came from a different clock (see PostPolls.isOver).
    -->
        <PostPolls
          polls={localPost.polls}
          {selectedOptions}
          onVoteClick={handleVoteClick}
          onSubmitVote={submitVote}
          isOver={pollIsOver}
          canVote={localPost.canVote !== false && !scheduled}
        />

        <!--
      THE TALLY SITS ON THE ACTION BAR, NOT UNDER IT. `ReactionsDisplay` used to be the next sibling
      and drew a second bordered row for it - 65 px of bar plus 49 px of tally on A1, where Facebook
      spends 44 px on both together. Passing it as a snippet keeps its five props here, where the
      post's reaction state already lives, while `PostActions` decides only where it sits.
    -->
        {#if !scheduled && participates}
          <div data-no-double-tap>
            <PostActions
              {userReaction}
              {showReactionPicker}
              reactionList={REACTIONS}
              commentCount={commentCountOf(localPost) || undefined}
              onQuickReact={() => void handleReaction(userReaction ?? DOUBLE_TAP_REACTION)}
              onOpenReactionPicker={() => (showReactionPicker = true)}
              onCloseReactionPicker={() => (showReactionPicker = false)}
              onReactionSelect={handleReaction}
              onCommentClick={
                canSeeComments
                  ? () => openCommentsSheet({ write: comments.length === 0 })
                  : undefined
              }
            >
              {#snippet reactionSummary()}
                <ReactionsDisplay
                  {reactionCounts}
                  reactions={localPost.reactions ?? {}}
                  showReactors={canSeeComments}
                  {currentUserId}
                  {userReaction}
                  reactionList={REACTIONS}
                  onReactionClick={handleReaction}
                />
              {/snippet}
            </PostActions>
          </div>
        {/if}

        {#if canSeeComments && !scheduled}
          <div data-no-double-tap>
            <CommentsPreview
              {comments}
              commentCount={commentCountOf(localPost)}
              {currentUserId}
              pendingCommentIds={thread.pending}
              onLike={(id) => void thread.like(id)}
              onOpen={openCommentsSheet}
              readOnly={!participates}
              canLike={canLikeComments}
            />
          </div>
        {/if}

        <!-- Inline card notifications. -->
        <PostFeedback {errorMessage} {actionMessage} />
      </Card>
    </div>
  </div>
{/if}

<!--
  THE THREAD (`PostCommentsSheet`): the shared bottom drawer on a phone, a dialog above, the box pinned above the
  keyboard. It is hosted HERE, on this card's own write path - the ledger, the pending rows, the
  report dialog and the draft all stay the card's - and `PostComments` is its body. Mounted only
  while open, so the box takes its draft back on every opening.
-->
{#if canSeeComments && !scheduled}
  <PostCommentsSheet open={commentsSheetOpen} onClose={() => (commentsSheetOpen = false)}>
    <PostComments
      {postId}
      {comments}
      {topLevelComments}
      {commentText}
      submittingComment={thread.submitting}
      pendingCommentIds={thread.pending}
      sendError={commentError}
      {currentUserId}
      {focusCommentId}
      autofocusComposer={sheetWrite}
      readOnly={!participates}
      canLike={canLikeComments}
      onCommentTextChange={async (text) => {
        commentText = text;
        commentError = '';
      }}
      onAddComment={handleAddComment}
      onLikeComment={(id) => void thread.like(id)}
      onEditComment={(id, text) => thread.edit(id, text)}
      onDeleteComment={(id) => thread.remove(id)}
      onHideComment={(id) => thread.setHidden(id, true)}
      onRestoreComment={(id) => thread.setHidden(id, false)}
      onReport={handleReportComment}
      onLoadOlder={() => thread.loadMore()}
      hasMoreComments={thread.hasMore}
      loadingMore={thread.loadingMore}
      totalCommentCount={commentCountOf(localPost)}
    />
  </PostCommentsSheet>
{/if}

<!--
  A comment and a post are reported through the same four reasons AND the same dialog, and until
  2026-09-14 the second half of that sentence was false: the post had its own 52 px-wide popover of
  radio buttons inside the header's action row, a second implementation of everything below.
-->
<ReportReasonDialog
  open={!!commentBeingReported}
  title={m.report_comment_dialog_title()}
  targetPreview={commentBeingReported?.text ?? ''}
  submitting={reportSubmitting}
  onSubmit={submitCommentReport}
  onClose={() => (commentBeingReported = null)}
/>

<ReportReasonDialog
  open={reportingPost}
  title={m.post_report_post_title()}
  targetPreview={localPost.markdown}
  submitting={reportSubmitting}
  onSubmit={submitReport}
  onClose={() => (reportingPost = false)}
/>

<!-- Mounted only while open: a feed of fifty cards does not need fifty idle pickers. -->
{#if republishMode}
  <RepublishDialog
    mode={republishMode}
    post={localPost}
    onClose={() => (republishMode = null)}
    onDone={() => {
      republishMode = null;
      void reloadAfterRepublication();
    }}
  />
{/if}
