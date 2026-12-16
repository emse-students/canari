/**
 * WHAT TO SHOW A READER WHOSE WRITE WAS REFUSED, AND WHY IT IS NOT ONE SENTENCE PER SCREEN.
 *
 * `publishPost` can fail seven ways. FIVE of them already had their own translated sentence at the
 * throw - the content is empty, the media token could not be minted, a poll has no options, a form
 * was not chosen, moderation refused - and one `catch` replaced all five with
 * `m.post_create_publish_error()`: "could not publish the post". A member reported exactly that on
 * a phone on 2026-09-21, and the sentence they were given could not distinguish the seven causes,
 * so the report could not either. Production settled only what it could see: no `POST /api/posts`
 * reached nginx in the whole hour, and `social-service` logged nothing - the failure happened
 * entirely on the device, and the device threw its reason away.
 *
 * So the rule that governs every other seam here applies: **classify at the THROW, as a type.** The
 * five sentences travel as {@link LocalizedError}; moderation travels as `MutedError`, because its
 * message is dev prose and each screen picks its own line; and a transport failure travels as
 * whatever `apiFetch` rejected with.
 *
 * THE THIRD BRANCH IS WHY THIS IS SHARED RATHER THAN INLINE. `PostCard.handleReaction` wraps
 * `assertNotMuted()` alone and shows `m.post_action_not_allowed()` for anything it throws - so a
 * reader whose radio dropped was told they are RESTRICTED BY MODERATION, which is not merely vague,
 * it is false and about them. One screen getting the mapping right does not help the next one, and
 * there are three.
 *
 * WHAT STAYS ON THE FALLBACK is deliberate and small: a refusal from the write itself, and anything
 * the media pipeline throws. Both are dev prose in English, both belong in the console, and neither
 * is a distinction the reader can act on. A fallback is a signal, so the composer logs the STAGE
 * beside it - which is the half that turns the next report into a lookup instead of a dig.
 */
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { POST_ATTACHMENTS_MAX, POST_ATTACHMENTS_TOO_MANY } from '$lib/posts/attachmentCap';
import { STUDENTS_ONLY_NOT_OFFERED } from '$lib/posts/studentsOnly';
import { POST_EVENT_NOT_OF_AUTHOR_ASSOCIATION } from '$lib/posts/postEventLink';
import { FORM_NOT_OF_ENTITY, FORM_NOT_ON_ANONYMOUS_POST } from '$lib/posts/editableForms';
import {
  INSTITUTION_REACH_INVALID,
  INSTITUTION_REACH_NOT_OFFERED,
  INSTITUTION_REACH_OUTSIDE_AUDIENCE,
  INSTITUTION_REACH_REQUIRED,
} from '$lib/posts/institutionReach';
import {
  COMMENT_POST_NOT_PUBLISHED,
  COMMENT_REMOVED_BY_MODERATION,
} from '$lib/posts/commentRemovedRefusal';
import { POST_EDIT_STALE } from '$lib/posts/editStaleRefusal';
import { MutedError } from '$lib/moderation/muteCheck';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { localizedMessage } from '$lib/utils/localizedError';
import { overDailyLimitSentence, uploadRefusalCause } from '$lib/utils/mediaErrors';
import { imageNotCleanableMessage } from '$lib/utils/imageFormat';
import { isVideoPrepareError } from '$lib/video/prepareVideoForUpload';
import { videoPrepareFailureMessage } from '$lib/video/videoPrepareMessages';

/**
 * The step the composer had reached, so a failure names WHERE and not only THAT.
 *
 * A value and not a stack trace on purpose: the line has to be readable in an in-app log export
 * from a phone, which is where this one would have been read.
 */
export type PublishStage =
  | 'moderation'
  | 'content'
  | 'mediaToken'
  | 'mediaPrepare'
  | 'mediaUpload'
  | 'poll'
  | 'form'
  | 'createPost';

/**
 * The sentence to show for a refused write, in the reader's language.
 *
 * @param error Whatever the screen caught.
 * @param fallback The localized line this screen declares for everything else - required rather
 *   than optional, for the same reason {@link localizedMessage} requires one: "could not publish",
 *   "could not comment" and "action not allowed" are three different screens and no default is
 *   right on all three.
 * @param context What the screen knows that the refusal does not carry: the name of the
 *   association the post is written as, which the event-link refusal's sentence names.
 * @returns A sentence in the reader's language, never dev prose.
 */
export function publishFailureMessage(
  error: unknown,
  fallback: string,
  context: { associationName?: string } = {}
): string {
  // Moderation first: it is reached through a transport that WORKED, and its message is dev prose,
  // so neither branch below would answer it correctly.
  if (error instanceof MutedError) return m.post_action_not_allowed();
  // "We could not ASK" is not "we asked and were told no", and it is the only cause here a reader
  // can act on. The sentence is `auth_`-prefixed for historical reasons and says nothing about
  // auth; a second key carrying the same French line would be a second thing to translate.
  if (isTransportFailure(error)) return m.auth_server_unreachable();
  // A video the device could not prepare names its own cause (`videoPrepareMessages.ts`). A cancel
  // the member asked for is filtered out by the composer before it gets here; were one to reach
  // this line anyway it would read as the fallback, never as nothing.
  // A post written with too many attachments is refused by CODE (the composers stop it first).
  if (error instanceof ApiRefusalError && error.code === POST_ATTACHMENTS_TOO_MANY) {
    return m.post_attachments_too_many({ max: POST_ATTACHMENTS_MAX });
  }
  // "Entre étudiants" asked where it is not offered (the composers offer it on the same types).
  if (error instanceof ApiRefusalError && error.code === STUDENTS_ONLY_NOT_OFFERED) {
    return m.post_students_only_not_offered();
  }
  // The reach of an institution's post (owner, 2026-11-10): each refusal names what to fix.
  if (error instanceof ApiRefusalError) {
    switch (error.code) {
      case INSTITUTION_REACH_REQUIRED:
        return m.post_reach_required();
      case INSTITUTION_REACH_NOT_OFFERED:
        return m.post_reach_not_offered();
      case INSTITUTION_REACH_INVALID:
        return m.post_reach_invalid();
      case INSTITUTION_REACH_OUTSIDE_AUDIENCE:
        return m.post_reach_outside_audience();
    }
  }
  // The event the post links is not its association's, nor co-organised by it (2026-11-26): the
  // pickers offer only what the author may link, so this is a list read before the author changed.
  if (error instanceof ApiRefusalError && error.code === POST_EVENT_NOT_OF_AUTHOR_ASSOCIATION) {
    return m.post_event_not_of_author_association({
      association: context.associationName?.trim() || m.post_event_author_association_fallback(),
    });
  }
  // The attached form refused (2026-11-14): the pickers offer only what the identity may attach, so
  // reaching these means a list read before a change - each still names what to fix.
  if (error instanceof ApiRefusalError && error.code === FORM_NOT_OF_ENTITY) {
    return m.post_form_not_of_entity();
  }
  if (error instanceof ApiRefusalError && error.code === FORM_NOT_ON_ANONYMOUS_POST) {
    return m.post_form_not_on_anonymous();
  }
  // A reply to (or a like of) a comment moderation removed while this copy still showed it live.
  if (error instanceof ApiRefusalError && error.code === COMMENT_REMOVED_BY_MODERATION) {
    return m.post_comment_removed_by_moderation_refusal();
  }
  // A comment on a post a reschedule moved back into the future after this copy was read.
  if (error instanceof ApiRefusalError && error.code === COMMENT_POST_NOT_PUBLISHED) {
    return m.post_comment_not_published_refusal();
  }
  // A queued edit written from a post that changed since (S1, review of #4484): nothing was overwritten.
  if (error instanceof ApiRefusalError && error.code === POST_EDIT_STALE) {
    return m.publish_queue_edit_stale();
  }
  const refusedPicture = imageNotCleanableMessage(error);
  if (refusedPicture) return refusedPicture;
  if (isVideoPrepareError(error)) return videoPrepareFailureMessage(error) ?? fallback;
  // A file over the server's ceiling (413): the one refusal a member can act on, so it says so
  // instead of the generic "could not publish". The sentence is the chat outbox's, never worded twice.
  if (uploadRefusalCause(error) === 'too-large') return m.outbox_upload_too_large();
  // A file the media service refused because the member reached the daily bound: its own sentence,
  // the one the chat thread shows (`overDailyLimitSentence`).
  return overDailyLimitSentence(error) ?? localizedMessage(error, fallback);
}
