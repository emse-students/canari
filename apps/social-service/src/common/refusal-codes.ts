/**
 * THE STABLE `code` OF THE REFUSALS SEVERAL SOCIAL-SERVICE AREAS SHARE (follows, moderation, posts).
 *
 * Each used to be a bare English sentence thrown at one site, so the only thing a client could do
 * with it was show the prose or read the status. A code is a TYPE: the client words it (or ignores
 * it) by the code and never reads the sentence. Codes are additive and never renamed. The bodies
 * are built with `refusalBody` (`refusal-body.ts`), which repeats the status.
 */
import { refusalBody } from './refusal-body';

/** 403 - the account is muted: it may not post, react, follow, repost or republish. */
export const ACCOUNT_RESTRICTED = 'ACCOUNT_RESTRICTED';
/** 404 - the comment does not exist (deleted, or never on that post). */
export const COMMENT_NOT_FOUND = 'COMMENT_NOT_FOUND';
/** 404 - the report does not exist. */
export const REPORT_NOT_FOUND = 'REPORT_NOT_FOUND';
/** 404 - the account has no moderation record (an unmute of someone never muted). */
export const MODERATION_RECORD_NOT_FOUND = 'MODERATION_RECORD_NOT_FOUND';

/** The 403 body of a muted account's act; the sentence beside the code is for logs and old clients. */
export const mutedRefusalBody = () =>
  refusalBody(
    403,
    ACCOUNT_RESTRICTED,
    'Your account has been restricted. You cannot post or react.'
  );

/** The 404 body of a comment that is not there. */
export const commentNotFoundBody = () => refusalBody(404, COMMENT_NOT_FOUND, 'Comment not found');

/** The 404 body of a report that is not there. */
export const reportNotFoundBody = () => refusalBody(404, REPORT_NOT_FOUND, 'Report not found');

/** The 404 body of an unmute with no record to clear. */
export const moderationRecordNotFoundBody = () =>
  refusalBody(404, MODERATION_RECORD_NOT_FOUND, 'Moderation record not found');
