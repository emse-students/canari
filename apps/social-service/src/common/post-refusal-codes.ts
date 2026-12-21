/**
 * THE STABLE `code` OF THE REFUSALS OF THE POSTS AREA (FEED, COMMENTS, POLLS, REELS, REPOSTS, REPUBLICATIONS, EDITS).
 *
 * Each used to be a bare English sentence thrown at one site, so a client could tell it from another
 * only by its prose. A code is a TYPE: the client words it (or ignores it) by the code and never reads
 * the sentence. One code per cause, additive, never renamed. The row is `[status, sentence]`: the
 * status is the one the exception class carries and the sentence is the dev-facing English old
 * clients already read, kept for logs. A site with a dynamic detail passes it as `message`; the code
 * does not move. No code here repeats one of another registry (`refusal-body.spec.ts` checks it).
 */
import { defineRefusals } from './refusal-body';

export const POST_REFUSALS = {
  POST_OR_MEMBER_NOT_FOUND: [404, 'Post or member not found'],
  COMMENT_ID_TAKEN: [409, 'This comment id is already taken'],
  COMMENT_ID_REMOVED_BY_MODERATION: [410, 'This comment was removed by moderation'],
  COMMENT_DELETED: [410, 'This comment was deleted'],
  COMMENT_REPLY_TARGET_INVALID: [400, 'replyToId must be a reply of the same thread'],
  POST_NOT_FOUND: [404, 'Post not found'],
  SOCIAL_FEED_NOT_AVAILABLE: [403, 'The social feed is not available to this account'],
  REPOST_NOT_FOUND: [404, 'Repost not found'],
  POST_DELETED: [410, 'This post was deleted'],
  POST_ID_TAKEN: [409, 'This post id is already taken'],
  POLL_NOT_FOUND: [404, 'Poll not found'],
  ANONYMOUS_VOTE_REFUSED: [400, 'An anonymous poll takes the vote once'],
  POLL_TOO_MANY_OPTIONS: [400, 'Too many options selected'],
  USER_ID_INVALID: [400, 'Invalid userId'],
  POLL_CLOSED: [400, 'Poll closed'],
  COMMENT_ID_ANOTHER_WRITER: [409, "This comment id is another writer's"],
  COMMENT_ID_NOT_YOURS: [409, 'This comment id is not yours on this post'],
  COMMENT_ID_NOT_QUEUED: [400, 'Not a queued comment id'],
  COMMENT_NESTING_LIMIT: [400, 'Comment nesting limit reached (max 3 levels)'],
  PARENT_COMMENT_NOT_FOUND: [404, 'Parent comment not found'],
  PICTURE_NOT_OWN_UPLOAD: [400, "a ...'s pictures must be files you uploaded yourself"],
  PICTURE_UNVERIFIABLE: [503, "The ...'s picture could not be verified, try again"],
  OWED_DELETE_NEEDS_SEEN_REPLIES: [400, 'An owed delete must carry seenReplyIds'],
  COMMENT_AS_ASSOCIATION_FORBIDDEN: [403, 'You may not comment in this association name'],
  POST_AS_ASSOCIATION_ROLE_REQUIRED: [
    400,
    'You need admin or owner role to post as this association',
  ],
  FEED_AUTH_REQUIRED: [401, 'Authentication required for ... feed'],
  NOT_YOUR_POST: [401, 'Not your post'],
  PUBLISH_AS_ASSOCIATION_FORBIDDEN: [403, 'You may not publish as this association'],
  POST_NOT_AVAILABLE: [403, 'Post not available'],
  FEED_NOT_MEMBER_READABLE: [400, 'This feed cannot be read as a member'],
  POST_ID_ANOTHER_AUTHOR: [409, "This post id is another author's"],
  REEL_VIDEO_NOT_OWN_UPLOAD: [
    400,
    "a reel's video must be a file you uploaded yourself that still exists - an unclaimed upload ('reel-pending') expires after the media service's pending window, upload it again",
  ],
  REEL_VIDEO_UNVERIFIABLE: [503, 'The reel video could not be verified, try again'],
  EDIT_ID_NOT_YOURS: [409, 'This edit id is not yours on this post'],
  EDIT_WITHDRAWN: [410, 'This edit was withdrawn'],
  EDIT_NOT_AVAILABLE: [410, 'This edit is not available'],
  EDIT_ID_TAKEN: [409, 'This edit id is already taken'],
  REEL_EDIT_CAPTION_ONLY: [400, "a reel's caption is the only thing that can be edited (got ...)"],
  REEL_FIELD_NOT_ALLOWED: [400, 'a reel cannot carry ...'],
  REEL_VIDEO_SHAPE_INVALID: [
    400,
    "a reel's video is vertical (width / height at most ..., 4:5, declared) or at most ... ms long",
  ],
  REEL_MEDIA_NOT_VIDEO: [400, 'a reel\'s media must be a video (type "video", mimeType "video/*")'],
  REEL_MEDIA_COUNT_INVALID: [400, 'a reel carries exactly one media (in `media`)'],
  REEL_DURATION_INVALID: [400, 'a reel needs an integer durationMs between 1 and ...'],
  REEL_FIELD_ON_NON_REEL: [400, 'durationMs belongs to a reel (kind: "reel")'],
  REPUBLISH_ASSOCIATION_ONLY: [400, 'Only an association republishes a post'],
  REPUBLISH_OWN_ASSOCIATION: [400, 'A post is already in its own association'],
  REPUBLISH_PERSONAL_NEEDS_CONSENT: [
    400,
    'A personal post is republished only with its author consent',
  ],
  REPUBLICATION_ALREADY: [409, 'This association has already republished this post'],
  REPUBLICATION_NOT_FOUND: [404, 'Republication not found'],
  REPUBLISH_FORBIDDEN: [403, 'You may not publish in this association name'],
} as const;

export type PostRefusalCode = keyof typeof POST_REFUSALS;

/**
 * Builds the body of a refusal of the posts area (feed, comments, polls, reels, reposts, republications, edits).
 *
 * @param code A key of `POST_REFUSALS`; it decides the status and the default sentence.
 * @param message A site's own sentence (a key, a number) for logs, when it must say more.
 */
export const postAreaRefusal = defineRefusals(POST_REFUSALS);
