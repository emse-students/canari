<script lang="ts">
  import MediaTrimChip from '$lib/components/posts/MediaTrimChip.svelte';
  import VideoTrimSheet from '$lib/components/posts/VideoTrimSheet.svelte';
  import { getVideoTrim } from '$lib/video/videoTrim';
  import { needsThumbIcon, resolveMediaType } from '$lib/utils/mediaLayout';
  import { Log } from '$lib/utils/Log';
  import { showToast } from '$lib/stores/toast.svelte';
  import {
    clearLocalDraft,
    isDraftRecord,
    dropStaleLocalDraft,
    keepOrClearLocalDraft,
    loadLocalDraft,
  } from '$lib/utils/localDraft';
  import {
    POST_ATTACHMENTS_MAX,
    admitAttachments,
    attachmentCapNotice,
  } from '$lib/posts/attachmentCap';
  import { FileText, Film, Music, CalendarCheck, CircleAlert } from '@lucide/svelte';
  import { slide } from 'svelte/transition';
  import { onMount, untrack } from 'svelte';
  import { MediaService, preparePostMedia } from '$lib/media';
  import { preparedMediaPlaceholder } from '$lib/reels/reelFirstFrame';
  import { getToken } from '$lib/stores/auth';
  import {
    isReel,
    updatePost,
    type PostEntity,
    type PostMediaRef,
    type UpdatePostPayload,
  } from '$lib/posts/api';
  import { getForm, getForms, type Form } from '$lib/forms/api';
  // A post cannot carry a DRAFT form (the server refuses it): the picker never offers one.
  import { publishedForms } from '$lib/forms/publish';
  import { attachableForms, withAttachedForm } from '$lib/posts/editableForms';
  import { buildCreateFormHref } from '$lib/posts/postComposerDraft';
  import {
    listLinkableValidatedCalendarEvents,
    type AssociationCalendarEvent,
  } from '$lib/associations/api';
  import MarkdownComposerField from '$lib/components/shared/MarkdownComposerField.svelte';
  import { trimComposerText } from '$lib/utils/markdown/composerText';
  import { m } from '$lib/paraglide/messages';
  import { linkableEventPickerOptions } from '$lib/utils/time';
  import { linkableEventsForAuthor } from '$lib/posts/postEventLink';
  import PollSection from './PollSection.svelte';
  import PostComposerBar from './PostComposerBar.svelte';
  import StudentsOnlySwitch from './StudentsOnlySwitch.svelte';
  import { studentsOnlyOffered } from '$lib/posts/studentsOnly';
  import InstitutionReachPicker from './InstitutionReachPicker.svelte';
  import {
    institutionReachOffered,
    isReachComplete,
    plainReach,
    reachDraftFrom,
    sameReach,
    type InstitutionReachDraft,
  } from '$lib/posts/institutionReach';
  import MediaThumbRemoveButton from './MediaThumbRemoveButton.svelte';
  import PickedMediaPreview from './PickedMediaPreview.svelte';
  import MediaCaptionChip from './MediaCaptionChip.svelte';
  import MediaCaptionField from './MediaCaptionField.svelte';
  import { shiftAfterRemoval } from './mediaCaptionIndex';
  import Picker from '$lib/components/ui/Picker.svelte';
  import { localPublishBlocker } from '$lib/posts/composerReadiness';
  import { publishFailureMessage } from '$lib/posts/publishFailure';
  import { LocalizedError } from '$lib/utils/localizedError';
  import {
    emptyPollOptions,
    filledPollOptions,
    normalizeMaxSelections,
    POLL_MIN_OPTIONS,
    type PollDraft,
    type PollDraftOption,
    type PollDraftIssue,
  } from '$lib/posts/pollDraft';
  import { toDatetimeLocalValue } from '$lib/utils/dates';
  import FormSection from './FormSection.svelte';
  import PostMedia from './PostMedia.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { mayBeVideo, withoutOverLongVideos } from '$lib/video/videoDurationLimit';
  import { enqueueFailureMessage } from '$lib/posts/publishQueue/enqueueFailure';
  import { prepareFilesBeforeQueue } from '$lib/posts/publishQueue/prepareComposerFiles';
  import { currentUserId } from '$lib/stores/userState.svelte';
  import { tapPostEdit } from '$lib/posts/postChangeWritesOwed';
  import { queueEdit } from '$lib/posts/publishQueue/queueWrites';
  import { serverQueuedWrites } from '$lib/stores/appVersionCheck.svelte';
  import { isVideoPrepareError } from '$lib/video/prepareVideoForUpload';
  import { VideoPreparationState } from '$lib/video/videoPreparationState.svelte';
  import VideoPreparationProgress from '$lib/components/shared/VideoPreparationProgress.svelte';

  /**
   * Full-featured post edit form, mirroring CreatePostForm.
   * Supports updating markdown, images, polls, attached form, scheduling,
   * linked calendar event, and payment association.
   * The post's association identity (associationId) is immutable and shown read-only.
   */
  interface Props {
    /** The post to edit. */
    post: PostEntity;
    /** Called with the updated post after a successful save. */
    onSaved: (updated: PostEntity) => void;
    /**
     * Called once an edit that ADDS MEDIA is on the device: the publish queue sends it, so the form
     * closes at once and the card hears the answer later (`postEdit.ts`).
     */
    onQueued: () => void;
    /** Called when the user cancels editing. */
    onCancel: () => void;
  }

  let { post, onSaved, onQueued, onCancel }: Props = $props();

  const EDIT_DRAFT_KIND = 'post-edit';
  /** The stored shape of the edit draft: the text alone (media and poll are not kept). */
  function readEditDraft(raw: unknown): { markdown: string; base: string } | null {
    return isDraftRecord(raw) && typeof raw.markdown === 'string' && typeof raw.base === 'string'
      ? { markdown: raw.markdown, base: raw.base }
      : null;
  }

  /** An explicit cancel throws the edit away - and its device copy with it. */
  function cancelEdit() {
    clearLocalDraft(EDIT_DRAFT_KIND, post.id);
    onCancel();
  }

  /**
   * A reel's caption is the only thing an edit may change (`assertReelEditShape`, docs/wiki/services/reels.md):
   * the form sends the caption alone, draws no attachment chip and no media strip, and takes no dropped
   * or pasted file. The server answers a body naming `media` on a reel with a 400, and a reel's own
   * video is exactly what an ordinary post's body would carry back.
   */
  const reel = untrack(() => isReel(post));

  // --- Text ---
  // What was typed and never saved (a failed save, a kill, a lost network) comes back, device-side
  // (`$lib/utils/localDraft`, owner 2026-11-30): the server's text only when no draft differs from it.
  // A draft typed against a text the server has since changed is DROPPED, never laid over the newer one.
  const keptEdit = untrack(() => {
    const draft = loadLocalDraft(EDIT_DRAFT_KIND, post.id, readEditDraft);
    if (draft && draft.base !== (post.markdown ?? '')) {
      dropStaleLocalDraft(EDIT_DRAFT_KIND, post.id);
      return null;
    }
    return draft;
  });
  let markdown = $state(untrack(() => keptEdit?.markdown ?? post.markdown ?? ''));

  // --- Media ---
  // Existing media already uploaded: show with PostMedia, removable.
  let existingMedia = $state<PostMediaRef[]>(untrack(() => [...(post.media ?? post.images ?? [])]));
  // New files chosen locally (not yet uploaded).
  let newFiles = $state<File[]>([]);
  let newFilePreviews = $state<string[]>([]);
  let newFileThumbIcons = $state<boolean[]>([]);
  let newMediaCaptions = $state<string[]>([]);
  /** Which new file's caption field is open under the strip - at most one (`MediaCaptionChip`). */
  let captionIndex = $state<number | null>(null);

  // --- Polls ---
  const _initialPoll = untrack(() => post.polls?.[0]);
  /** Existing poll ID preserved to maintain vote history when options are unchanged. */
  let existingPollId = $state(untrack(() => _initialPoll?.id ?? ''));
  let includePoll = $state(untrack(() => (post.polls?.length ?? 0) > 0));
  let pollQuestion = $state(untrack(() => _initialPoll?.question ?? ''));
  let pollOptions = $state<PollDraftOption[]>(
    untrack(() => {
      // THE STORED IDS COME WITH THEM, and go back out on save: a vote was cast against an option
      // id, so an option that keeps its id keeps its tally. See `posts.service.ts`.
      const stored = (_initialPoll?.options ?? []).map((o: { id: string; label: string }) => ({
        id: o.id,
        label: o.label,
      }));
      return stored.length >= POLL_MIN_OPTIONS ? stored : emptyPollOptions();
    })
  );
  let pollMultipleChoice = $state(untrack(() => _initialPoll?.multipleChoice ?? false));
  let pollMaxSelections = $state<number | null>(untrack(() => _initialPoll?.maxSelections ?? null));
  /**
   * The deadline as it was STORED, so the rule that a deadline must be in the future can tell a
   * date the reader just typed from one they merely opened. A poll that closed yesterday is a
   * perfectly good poll to fix a typo on.
   */
  const _initialEndsAt = untrack(() =>
    _initialPoll?.endsAt ? toDatetimeLocalValue(_initialPoll.endsAt) : ''
  );
  let pollEndsAt = $state(_initialEndsAt);
  // Fixed at creation: shown read-only and never sent, the server keeps the stored value.
  let pollAnonymous = $state(untrack(() => _initialPoll?.anonymous === true));
  /** Which poll field the last refused save was waiting on, shown inside the card. */
  let pollIssue = $state<PollDraftIssue | null>(null);

  /** The poll as the rules in `pollDraft.ts` want it, or `null` when the toggle is off. */
  const pollDraft = $derived<PollDraft | null>(
    includePoll
      ? {
          question: pollQuestion,
          options: pollOptions,
          multipleChoice: pollMultipleChoice,
          maxSelections: pollMaxSelections,
          endsAt: pollEndsAt,
        }
      : null
  );

  // --- Form attachment ---
  let includeForm = $state(untrack(() => !!post.attachedFormId));
  let selectedFormId = $state(untrack(() => post.attachedFormId ?? ''));
  let availableForms = $state<Form[]>([]);

  // --- Scheduled publication ---
  let scheduledAt = $state(
    untrack(() => (post.scheduledAt ? new Date(post.scheduledAt).toISOString().slice(0, 16) : ''))
  );

  // --- Association identity (immutable, but the linked event is editable) ---
  let selectedLinkedCalendarEventId = $state(untrack(() => post.linkedCalendarEventId ?? ''));
  let linkableCalendarEvents = $state<AssociationCalendarEvent[]>([]);
  let loadingLinkableEvents = $state(false);
  const linkableEventOptions = $derived(
    linkableEventPickerOptions(
      linkableEventsForAuthor(
        linkableCalendarEvents,
        post.associationId ?? null,
        post.linkedCalendarEventId
      ),
      loadingLinkableEvents
    )
  );
  // --- "Entre étudiants" (owner, 2026-11-04, decision 5: changed after publication, both ways) ---
  let studentsOnly = $state(untrack(() => post.studentsOnly === true));
  /**
   * Offered on an association's or a list's post; and on any post that already carries it, so it
   * can always be given back to its audience, whatever its entity became since.
   */
  const studentsOnlyEditable = $derived(
    post.studentsOnly === true || studentsOnlyOffered(post.association?.type)
  );

  // --- The reach of an institution's post (owner, 2026-11-10: editable after publishing, both ways) ---
  /** As served: an institution post published before the reach existed starts with nothing ticked. */
  const servedReach = untrack(() => reachDraftFrom(post.reach));
  let reach = $state<InstitutionReachDraft>(untrack(() => reachDraftFrom(post.reach)));
  /** Drawn on an institution's post, and on any post that already carries a reach. */
  const reachEditable = $derived(
    !!post.associationId && (!!post.reach || institutionReachOffered(post.association?.type))
  );
  /**
   * The AUTHOR changed the picker (review of #3314): the picker also prunes, on its own, a ticked
   * space the audience no longer holds - that is not a choice, so it never sends a reach by itself.
   */
  let reachTouched = $state(false);
  const reachChanged = $derived(reachEditable && reachTouched && !sameReach(reach, servedReach));
  /** A changed choice that is not complete yet holds the save: an incomplete reach is never sent. */
  const reachPending = $derived(reachChanged && !isReachComplete(reach));

  // --- UI state ---
  let saving = $state(false);
  let errorMessage = $state('');
  /** A newly picked video being re-encoded on the device during a DIRECT save (decision C3). */
  const videoPreparation = new VideoPreparationState();
  let editorField = $state<MarkdownComposerField | null>(null);

  /*
   * NO TIMER CLEARS THE ERROR BANNER, for the reason `CreatePostForm` gives at length: this one
   * erased itself after 5 seconds, so a keyboard covering it for that long left an editor that does
   * not save and says nothing. It is cleared by the next attempt, a successful save, or its own
   * dismiss button.
   */

  const mediaService = new MediaService();
  /** The video whose trim sheet is open, if any (opened from the thumbnail chip or the lower-quality toast). */
  let trimTarget = $state<File | null>(null);
  /** Bumped when a trim is kept or cleared: the registry is a WeakMap, so the chip re-reads on this. */
  let trimTick = $state(0);
  function isTrimmed(f: File): boolean {
    void trimTick;
    return getVideoTrim(f) !== undefined;
  }

  /** Every change of the text is kept on the device while it differs from the saved post. */
  $effect(() => {
    const text = markdown;
    keepOrClearLocalDraft(
      EDIT_DRAFT_KIND,
      post.id,
      { markdown: text, base: post.markdown ?? '' },
      text !== (post.markdown ?? '')
    );
  });

  onMount(async () => {
    if (keptEdit) {
      Log.d('POST_EDITOR', `edit of ${post.id.slice(0, 8)} restored from the device`);
      showToast(m.local_draft_restored(), 'info');
    }
    try {
      // The post's identity is fixed: only the forms it may attach, plus the one it carries (kept as
      // is, even from before the rule - the server judges only a CHANGED form).
      availableForms = await withAttachedForm(
        attachableForms(publishedForms(await getForms()), {
          associationId: post.associationId ?? null,
          anonymous: post.anonymous === true,
        }),
        post.attachedFormId,
        getForm
      );
    } catch (e) {
      console.error('Failed to load forms for edit', e);
    }

    if (post.associationId) {
      loadingLinkableEvents = true;
      try {
        linkableCalendarEvents = await listLinkableValidatedCalendarEvents(post.associationId);
      } catch (e) {
        console.error('Failed to load linkable calendar events', e);
      } finally {
        loadingLinkableEvents = false;
      }
    }
  });

  /**
   * Adds media to the pending list, whatever route it arrived by.
   *
   * The picker, a drop and a paste all end here: the editor body is Markdown and cannot hold an
   * image, so the only place one can go is this list (user, 2026-09-18).
   */
  async function addFiles(picked: File[]) {
    if (reel || picked.length === 0) return;
    // A video too long for the ceiling is refused here, from its metadata (videoDurationLimit.ts).
    const incoming = !picked.some(mayBeVideo)
      ? picked
      : await withoutOverLongVideos(picked, mediaService, (f) => (trimTarget = f));
    if (incoming.length === 0) return;
    if (saving) {
      // The new media are SNAPSHOT before a long preparation: a pick now would not be in the edit.
      Log.d('POST_EDITOR', 'media pick ignored: the edit is being saved');
      return;
    }
    // At most ten attachments a post, kept ones included: as many as fit are taken, the rest are said.
    const admitted = admitAttachments(existingMedia.length + newFiles.length, incoming);
    const notice = attachmentCapNotice(admitted);
    if (notice) showToast(notice);
    const files = admitted.accepted;
    if (files.length === 0) return;
    newFiles = [...newFiles, ...files];
    newFilePreviews = [
      ...newFilePreviews,
      ...files.map((f) => (needsThumbIcon(f) ? '' : URL.createObjectURL(f))),
    ];
    newFileThumbIcons = [...newFileThumbIcons, ...files.map((f) => needsThumbIcon(f))];
    newMediaCaptions = [...newMediaCaptions, ...files.map(() => '')];
  }

  /** Removes an existing media item (already uploaded) by index. */
  function removeExistingMedia(i: number) {
    if (saving) {
      Log.d('POST_EDITOR', 'media removal ignored: the edit is being saved');
      return;
    }
    existingMedia = existingMedia.filter((_, idx) => idx !== i);
  }

  /** Removes a newly picked (not yet uploaded) file by index. */
  function removeNewFile(i: number) {
    if (saving) {
      Log.d('POST_EDITOR', 'media removal ignored: the edit is being saved');
      return;
    }
    if (newFilePreviews[i]) URL.revokeObjectURL(newFilePreviews[i]);
    newFiles = newFiles.filter((_, idx) => idx !== i);
    newFilePreviews = newFilePreviews.filter((_, idx) => idx !== i);
    newFileThumbIcons = newFileThumbIcons.filter((_, idx) => idx !== i);
    newMediaCaptions = newMediaCaptions.filter((_, idx) => idx !== i);
    captionIndex = shiftAfterRemoval(captionIndex, i);
  }

  /** Icon matching the media type for generic file previews. */
  function fileTypeIcon(file: File) {
    if (file.type.startsWith('video/')) return Film;
    if (file.type.startsWith('audio/')) return Music;
    return FileText;
  }

  /**
   * The DIRECT way of an edit's new media, for an estate that does not serve `queuedWrites` yet:
   * each file is prepared, encrypted and uploaded here, one at a time, and the refs go into the one
   * PATCH. The queue (`queueEdit`) replaces it the day the estate advertises the capability.
   */
  async function uploadNewFilesDirect(): Promise<PostMediaRef[]> {
    const uploadedRefs: PostMediaRef[] = [];
    const limits = await mediaService.uploadLimits();
    for (let i = 0; i < newFiles.length; i++) {
      const range = getVideoTrim(newFiles[i]);
      const { file, dims, loudness } = await preparePostMedia(newFiles[i], {
        ...videoPreparation.optionsFor(limits?.maxPlaintextBytes),
        ...(range ? { range } : {}),
      });
      videoPreparation.finish();
      // Read at upload time: the token is the one the refresh keeps live, never a copy held by the form.
      let uploadToken: string;
      try {
        uploadToken = await getToken();
      } catch {
        throw new LocalizedError(m.post_create_image_token_error());
      }
      const ref = await mediaService.encryptAndUpload(file, uploadToken, dims, 'archive');
      const caption = newMediaCaptions[i]?.trim();
      // The same placeholder the publish queue sends: a reader draws it before a byte arrives.
      const placeholder = await preparedMediaPlaceholder(file);
      uploadedRefs.push({
        ...ref,
        ...(placeholder ? { placeholder } : {}),
        ...(loudness ? { loudness } : {}),
        ...(caption ? { caption } : {}),
      });
    }
    return uploadedRefs;
  }

  async function submitEdit() {
    Log.d('POST_EDITOR', 'submitEdit');
    saving = true;
    errorMessage = '';
    // Reassigned in front of the queue step, so the console line names where a refusal came from.
    let stage: 'save' | 'prepare' | 'queue' = 'save';
    try {
      markdown = trimComposerText(markdown);

      // THE SAME RULE AS THE COMPOSER'S, FROM THE SAME MODULE, AND BEFORE ANY UPLOAD. It ran after
      // the uploads, behind an empty-content check that threw English dev prose - which the catch
      // below replaced with "Impossible d'enregistrer", so an editor was told nothing at all, and a
      // poll with one option still paid for every new photo first. `localPublishBlocker` counts
      // media without needing them uploaded, so the question is answered here, for nothing.
      const blocker = localPublishBlocker({
        markdown,
        fileCount: existingMedia.length + newFiles.length,
        poll: pollDraft,
        storedPollEndsAt: _initialEndsAt,
        form: includeForm ? { selectedFormId, availableCount: availableForms.length } : null,
      });
      pollIssue = blocker?.pollIssue ?? null;
      if (blocker) throw new LocalizedError(blocker.message);
      // BEFORE any upload: a post over the cap would be refused by the server after every new blob
      // was already sent. The composer stops adding at the cap, so this is a net, never a path.
      if (existingMedia.length + newFiles.length > POST_ATTACHMENTS_MAX) {
        throw new LocalizedError(m.post_attachments_too_many({ max: POST_ATTACHMENTS_MAX }));
      }

      // WHICH WAY NEW MEDIA TRAVEL IS DECIDED BY WHAT THE ESTATE SERVES, never by a failure: while
      // `/api/version` does not advertise `queuedWrites` (production before its deploy - a tester
      // build reaches phones first), the edit uploads them itself and sends one PATCH, as it always did.
      const viaQueue = newFiles.length > 0 && serverQueuedWrites() === true;
      const uploadedRefs: PostMediaRef[] = [];
      if (newFiles.length > 0 && !viaQueue) {
        Log.d(
          'POST_EDITOR',
          `queuedWrites not served (${String(serverQueuedWrites())}): ${newFiles.length} new media upload from the editor`
        );
        uploadedRefs.push(...(await uploadNewFilesDirect()));
      }

      const payload: UpdatePostPayload = reel
        ? { markdown, ...(studentsOnlyEditable ? { studentsOnly } : {}) }
        : {
            markdown,
            media: [...existingMedia, ...uploadedRefs],
            scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null,
            attachedFormId: includeForm && selectedFormId ? selectedFormId : null,
            linkedCalendarEventId: selectedLinkedCalendarEventId || null,
            // Named only where the switch is drawn: absent leaves the stored value as it is.
            ...(studentsOnlyEditable ? { studentsOnly } : {}),
          };
      if (studentsOnlyEditable && studentsOnly !== (post.studentsOnly === true)) {
        Log.d('STUDENTS_ONLY', `edit turns the switch ${studentsOnly ? 'ON' : 'off'}`);
      }
      // Sent only when the author changed it AND completed it: absent leaves the stored reach alone.
      if (reachChanged && isReachComplete(reach)) {
        payload.reach = plainReach(reach);
        Log.d(
          'INSTITUTION_REACH',
          `edit sets the reach to ${reach.spaces.length} space(s), public ${reach.public}`
        );
      }

      if (reel) {
        // A reel carries no poll: naming none is not naming `polls` at all.
      } else if (includePoll) {
        const options = filledPollOptions(pollOptions);
        payload.polls = [
          {
            ...(existingPollId ? { id: existingPollId } : {}),
            question: pollQuestion.trim(),
            options,
            multipleChoice: pollMultipleChoice,
            maxSelections: normalizeMaxSelections(
              pollMaxSelections,
              options.length,
              pollMultipleChoice
            ),
            endsAt: pollEndsAt ? new Date(pollEndsAt).toISOString() : null,
          },
        ];
      } else {
        payload.polls = [];
      }

      // What this edit starts from - the same expression as `existingMedia` above: the server refuses
      // the edit (409 POST_EDIT_STALE) when the post is no longer that, whichever way it is sent.
      const startedFrom = {
        markdown: post.markdown,
        mediaIds: (post.media ?? post.images ?? []).map((r) => r.mediaId),
      };

      if (viaQueue) {
        // NEW MEDIA GO THROUGH THE PUBLISH QUEUE, as a new post's do: the editor closes once the edit
        // and its files are on the device, and the queue prepares and uploads them one at a time in
        // resumable parts, then sends ONE PATCH (`queuedWrite.ts`). An edit with nothing to upload
        // is one small request, sent here, answered here.
        const userId = currentUserId();
        if (!userId) throw new LocalizedError(m.post_edit_save_error());
        // SNAPSHOT before the preparation, which can take minutes: the edit is made of what the
        // member saved, never of what the list holds when it ends (picking and removing are
        // also refused while saving). A video over the upload ceiling is prepared HERE, as the
        // post composer does (`prepareFilesBeforeQueue`), never queued raw.
        const files = [...newFiles];
        const captions = [...newMediaCaptions];
        stage = 'prepare';
        const early = await prepareFilesBeforeQueue(files, mediaService, videoPreparation);
        stage = 'queue';
        const { media: keep, ...rest } = payload;
        await queueEdit(userId, {
          postId: post.id,
          keep: keep ?? [],
          base: startedFrom,
          payload: rest,
          files: files.map((file, i) => ({ file, caption: captions[i], early: early[i] })),
        });
        newFilePreviews.forEach((url) => URL.revokeObjectURL(url));
        clearLocalDraft(EDIT_DRAFT_KIND, post.id);
        onQueued();
        return;
      }

      // AN EDIT THAT ADDS NO FILE IS OWED TO THE DURABLE BASE (`postChangeWritesOwed.ts`): with no
      // network it is kept, sent at the reconnect (also after a kill), and the server's own stale guard
      // (`base`) refuses it if the post changed meanwhile. The direct upload path keeps `updatePost`:
      // its files are blobs, not a SET write.
      if (newFiles.length === 0) {
        const userId = currentUserId();
        if (!userId) throw new LocalizedError(m.post_edit_save_error());
        const { result, refusal } = await tapPostEdit(userId, post.id, {
          ...payload,
          base: startedFrom,
        });
        Log.d('POST_EDITOR', `the edit ended ${result}`);
        if (result === 'dropped') {
          // The server said no: the editor stays open on what was typed, with the reason.
          throw refusal ?? new LocalizedError(m.post_edit_save_error());
        }
        clearLocalDraft(EDIT_DRAFT_KIND, post.id);
        if (result === 'pending') showToast(m.post_edit_owed(), 'info');
        // `sent`: the card hears the answer on the post bus, as for a queued edit.
        onQueued();
        return;
      }

      const updated = await updatePost(post.id, { ...payload, base: startedFrom });
      // Revoke new previews now that the upload succeeded (a direct save).
      newFilePreviews.forEach((url) => URL.revokeObjectURL(url));
      clearLocalDraft(EDIT_DRAFT_KIND, post.id);
      onSaved(updated);
    } catch (err) {
      if (isVideoPrepareError(err) && err.fault === 'aborted') {
        // The member pressed the cross on the progress line: the editor stays as it was.
        Log.d('POST_EDITOR', 'save stopped: video preparation cancelled');
        return;
      }
      // Accused, not debug-logged: this is the one failure an editor reports (see CreatePostForm).
      console.error(`[POST_EDITOR] save failed at ${stage}`, err);
      errorMessage =
        stage === 'queue'
          ? enqueueFailureMessage(err)
          : publishFailureMessage(err, m.post_edit_save_error(), {
              associationName: post.association?.name,
            });
    } finally {
      videoPreparation.finish();
      saving = false;
    }
  }
</script>

<article
  class="bg-cn-surface relative overflow-hidden rounded-lg border border-black/5 shadow-sm transition-all duration-300 dark:border-white/10"
>
  <!-- Header: what this is, and - since the identity cannot change - who it is published as. -->
  <div class="border-cn-border border-b px-5 py-3">
    <p class="text-text-main text-sm font-bold">{m.post_edit_post_label()}</p>
    {#if post.association}
      <p class="text-text-muted text-2xs mt-0.5 font-semibold">
        {m.post_edit_published_as()}
        <span class="text-accent-text">{post.association.name}</span>
      </p>
    {/if}
  </div>

  <div class="p-4 sm:p-5">
    {#if studentsOnlyEditable}
      <div class="mb-5">
        <StudentsOnlySwitch bind:checked={studentsOnly} busy={saving} />
      </div>
    {/if}
    {#if reachEditable && post.associationId}
      <div class="mb-5">
        <InstitutionReachPicker
          bind:reach
          associationId={post.associationId}
          associationName={post.association?.name ?? ''}
          busy={saving}
          required={!!post.reach}
          ontouch={() => (reachTouched = true)}
        />
      </div>
    {/if}
    <!-- Association selectors (linked event) for association posts. -->
    {#if post.associationId}
      <div class="mb-5 grid gap-4 sm:grid-cols-2">
        <!-- Link to a validated event. -->
        <div class="sm:col-span-2">
          <label
            for="edit-post-linked-calendar-event"
            class="text-text-muted text-2xs mb-1.5 ml-1 flex items-center gap-1.5 font-bold"
          >
            <CalendarCheck size={14} strokeWidth={2.5} class="text-accent-text" />
            {m.post_create_link_event_label()}
          </label>
          <Picker
            id="edit-post-linked-calendar-event"
            value={selectedLinkedCalendarEventId}
            options={linkableEventOptions}
            onValueChange={(v) => (selectedLinkedCalendarEventId = v)}
            label={m.post_create_link_event_label()}
            disabled={loadingLinkableEvents}
            variant="field"
          />
          <p class="text-text-muted text-2xs mt-1.5 ml-1">
            {m.post_create_validated_events_hint()}
          </p>
        </div>
      </div>
    {/if}

    <!-- Text area + image preview. -->
    <div
      class="rounded-panel relative mb-2 border border-black/5 bg-black/5 p-2 shadow-inner transition-colors dark:border-white/10 dark:bg-black/40"
    >
      <MarkdownComposerField
        bind:this={editorField}
        bind:value={markdown}
        onmedia={addFiles}
        showToolbar={false}
        placeholder={m.post_create_message_placeholder()}
        minHeight="120px"
        editorClass="min-h-[120px] w-full max-w-full rounded-xl bg-transparent px-4 py-3.5 text-sm sm:text-sm font-medium leading-relaxed text-text-main"
      />

      <!-- Existing media + newly added media. -->
      {#if !reel && (existingMedia.length > 0 || newFiles.length > 0)}
        <div
          class="flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-3 pt-2 pb-3"
          transition:slide={{ duration: 200 }}
          role="list"
        >
          <!-- Existing media (already uploaded) -->
          {#each existingMedia as mediaItem, i (mediaItem.mediaId)}
            <div
              class="flex w-[100px] shrink-0 snap-start flex-col gap-2 sm:w-[120px]"
              role="listitem"
            >
              <div
                class="group relative aspect-square w-full overflow-hidden rounded-lg border border-black/10 shadow-sm dark:border-white/10"
              >
                <PostMedia media={mediaItem} compact />
                {#if !saving}
                  <MediaThumbRemoveButton
                    label={m.post_edit_remove_image_aria()}
                    title={m.common_delete_button()}
                    onclick={() => removeExistingMedia(i)}
                  />
                {/if}
              </div>
              {#if mediaItem.caption}
                <p
                  class="text-text-muted text-2xs w-full truncate rounded-lg px-2.5 py-1.5 font-semibold"
                  title={mediaItem.caption}
                >
                  {mediaItem.caption}
                </p>
              {/if}
            </div>
          {/each}

          <!-- New files (local, not yet uploaded). -->
          {#each newFiles as file, i (`${i}:${file.name}`)}
            {const Icon = $derived(fileTypeIcon(file))}
            <div
              class="flex w-[100px] shrink-0 snap-start flex-col gap-2 sm:w-[120px]"
              role="listitem"
            >
              <div
                class="group relative aspect-square w-full overflow-hidden rounded-lg border border-black/10 shadow-sm dark:border-white/10"
              >
                {#if newFileThumbIcons[i]}
                  <div
                    class="text-text-muted flex h-full w-full flex-col items-center justify-center gap-1.5 bg-black/5 dark:bg-white/5"
                  >
                    <Icon size={28} strokeWidth={1.5} />
                    <span class="text-2xs w-full truncate px-2 text-center font-bold uppercase">
                      {file.type.split('/')[1] ?? 'file'}
                    </span>
                  </div>
                {:else}
                  <PickedMediaPreview
                    {file}
                    src={newFilePreviews[i]}
                    alt={m.post_create_image_preview_alt()}
                    class="transition-transform duration-500 group-hover:scale-105"
                  />
                {/if}
                {#if !saving}
                  <MediaThumbRemoveButton
                    label={m.post_edit_remove_image_aria()}
                    title={m.common_delete_button()}
                    onclick={() => removeNewFile(i)}
                  />
                {/if}
                {#if !saving && !newFileThumbIcons[i] && mayBeVideo(file)}
                  <MediaTrimChip trimmed={isTrimmed(file)} onclick={() => (trimTarget = file)} />
                {/if}
                <MediaCaptionChip
                  hasCaption={!!newMediaCaptions[i]?.trim()}
                  active={captionIndex === i}
                  onclick={() => (captionIndex = captionIndex === i ? null : i)}
                />
              </div>
            </div>
          {/each}
        </div>
        {#if captionIndex !== null && captionIndex < newFiles.length}
          <div class="px-3 pb-3">
            {#key captionIndex}
              <MediaCaptionField
                bind:value={newMediaCaptions[captionIndex]}
                position={existingMedia.length + captionIndex + 1}
                onDone={() => (captionIndex = null)}
              />
            {/key}
          </div>
        {/if}
      {/if}
    </div>
  </div>

  <!-- Optional sections & footer. -->
  <div class="space-y-4 border-t border-black/5 px-4 pt-5 pb-5 sm:px-5 dark:border-white/10">
    <!-- Sondage -->
    {#if includePoll}
      <div transition:slide={{ duration: 300, easing: (t) => t * (2 - t) }}>
        <PollSection
          bind:question={pollQuestion}
          bind:options={pollOptions}
          bind:multipleChoice={pollMultipleChoice}
          bind:maxSelections={pollMaxSelections}
          bind:endsAt={pollEndsAt}
          bind:anonymous={pollAnonymous}
          anonymousFixed
          issue={pollIssue}
          onRemove={() => {
            includePoll = false;
            existingPollId = '';
            pollIssue = null;
          }}
        />
      </div>
    {/if}

    <!-- Attached form. -->
    {#if includeForm}
      <div transition:slide={{ duration: 300, easing: (t) => t * (2 - t) }}>
        <FormSection
          bind:selectedFormId
          {availableForms}
          createFormHref={buildCreateFormHref()}
          onBeforeCreateForm={() => {}}
          onRemove={() => (includeForm = false)}
        />
      </div>
    {/if}

    <!-- Error banner: stays until the next attempt, a save, or the reader dismisses it. -->
    {#if errorMessage}
      <div
        transition:slide={{ duration: 200 }}
        role="alert"
        class="flex items-start gap-2.5 rounded-lg bg-red-500/10 px-3 py-2.5 text-red-600 dark:text-red-400"
      >
        <CircleAlert size={18} strokeWidth={2.5} class="mt-0.5 shrink-0" />
        <span class="flex-1 text-sm leading-snug font-semibold">{errorMessage}</span>
        <Button
          variant="bare"
          onclick={() => (errorMessage = '')}
          class="shrink-0 text-xs font-bold outline-none hover:underline focus-visible:underline"
        >
          {m.post_create_error_dismiss_label()}
        </Button>
      </div>
    {/if}

    {#if videoPreparation.fraction !== null}
      <VideoPreparationProgress
        fraction={videoPreparation.fraction}
        oncancel={() => videoPreparation.cancel()}
      />
    {/if}

    <PostComposerBar
      onFiles={addFiles}
      attachmentCount={saving ? POST_ATTACHMENTS_MAX : existingMedia.length + newFiles.length}
      captionOnly={reel}
      onFormat={(type) => editorField?.format(type)}
      pollActive={includePoll}
      onTogglePoll={() => (includePoll = !includePoll)}
      formActive={includeForm}
      onToggleForm={
        post.anonymous && !post.attachedFormId ? undefined : () => (includeForm = !includeForm)
      }
      bind:scheduledAt
    >
      {#snippet action()}
        <Button
          variant="bare"
          onclick={cancelEdit}
          class="text-text-muted hover:text-text-main focus-visible:ring-accent/50 shrink-0 rounded-lg px-3 py-2 text-sm font-bold transition-colors outline-none focus-visible:ring-2"
        >
          {m.common_cancel_button()}
        </Button>
        <Button
          type="button"
          class="shrink-0"
          disabled={
            saving ||
            reachPending ||
            (!markdown.trim() && (reel || (existingMedia.length === 0 && newFiles.length === 0)))
          }
          loading={saving}
          onclick={submitEdit}
        >
          {saving ? m.common_saving_label() : m.post_edit_save_button()}
        </Button>
      {/snippet}
    </PostComposerBar>
  </div>
</article>

{#if trimTarget}
  <VideoTrimSheet
    file={trimTarget}
    media={mediaService}
    onClose={() => (trimTarget = null)}
    onApplied={() => trimTick++}
  />
{/if}
