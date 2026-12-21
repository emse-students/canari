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

/*
 * The refusals of the third slice (2026-12-21): the "not found" family of the small areas
 * (coorganisation, proposals, canaquiz, spaces, read grants, user tags) and the typed 400, 403 and
 * 409 of the proposals and cotisation routes. One code per cause; the optional `message` keeps a
 * site's own sentence (a parent association, a named tier) for logs without changing the code.
 */
export const ASSOCIATION_NOT_FOUND = 'ASSOCIATION_NOT_FOUND';
export const EVENT_NOT_FOUND = 'EVENT_NOT_FOUND';
export const SPACE_NOT_FOUND = 'SPACE_NOT_FOUND';
export const QUIZ_NOT_FOUND = 'QUIZ_NOT_FOUND';
export const GAME_NOT_FOUND = 'GAME_NOT_FOUND';
export const PLAYER_NOT_FOUND = 'PLAYER_NOT_FOUND';
export const ANSWER_NOT_FOUND = 'ANSWER_NOT_FOUND';
export const USER_NOT_FOUND = 'USER_NOT_FOUND';
export const TAG_NOT_FOUND = 'TAG_NOT_FOUND';
export const PROPOSAL_NOT_FOUND = 'PROPOSAL_NOT_FOUND';
export const CANAQUIZ_DISABLED = 'CANAQUIZ_DISABLED';
export const COORGANISER_IS_OWNER = 'COORGANISER_IS_OWNER';
export const COORGANISER_ALREADY = 'COORGANISER_ALREADY';
export const PROPOSAL_KIND_UNKNOWN = 'PROPOSAL_KIND_UNKNOWN';
export const PROPOSAL_KIND_MISADDRESSED = 'PROPOSAL_KIND_MISADDRESSED';
export const PROPOSER_NOT_ALLOWED = 'PROPOSER_NOT_ALLOWED';
export const PROPOSAL_ALREADY_MADE = 'PROPOSAL_ALREADY_MADE';
export const PROPOSALS_VIEW_FORBIDDEN = 'PROPOSALS_VIEW_FORBIDDEN';
export const PROPOSAL_DECIDE_FORBIDDEN = 'PROPOSAL_DECIDE_FORBIDDEN';
export const PROPOSAL_NO_RECEIVER = 'PROPOSAL_NO_RECEIVER';
export const PROPOSAL_ALREADY_DECIDED = 'PROPOSAL_ALREADY_DECIDED';
export const COTISATION_NOT_ENABLED = 'COTISATION_NOT_ENABLED';
export const COTISATION_TIER_UNKNOWN = 'COTISATION_TIER_UNKNOWN';
export const COTISATION_TIER_REQUIRED = 'COTISATION_TIER_REQUIRED';

/** A 404 body for `code`, worded `message` for logs and old clients. */
const notFound = (code: string, message: string) => (m?: string) =>
  refusalBody(404, code, m ?? message);

export const associationNotFoundBody = notFound(ASSOCIATION_NOT_FOUND, 'Association not found');
export const eventNotFoundBody = notFound(EVENT_NOT_FOUND, 'Event not found');
export const spaceNotFoundBody = notFound(SPACE_NOT_FOUND, 'Space not found');
export const quizNotFoundBody = notFound(QUIZ_NOT_FOUND, 'Quiz not found');
export const gameNotFoundBody = notFound(GAME_NOT_FOUND, 'Game not found');
export const playerNotFoundBody = notFound(PLAYER_NOT_FOUND, 'Player not found');
export const answerNotFoundBody = notFound(ANSWER_NOT_FOUND, 'Answer not found');
export const userNotFoundBody = notFound(USER_NOT_FOUND, 'Unknown user');
export const tagNotFoundBody = notFound(TAG_NOT_FOUND, 'Tag not found');
export const proposalNotFoundBody = notFound(PROPOSAL_NOT_FOUND, 'Proposal not found');

/** 404 - CanaQuiz is switched off on this server; the client draws no entry point. */
export const canaquizDisabledBody = () =>
  refusalBody(404, CANAQUIZ_DISABLED, 'CanaQuiz is not available');

/** 400/403/409 bodies of the coorganisation, proposals and cotisation routes. */
export const coorganiserIsOwnerBody = () =>
  refusalBody(400, COORGANISER_IS_OWNER, 'An event is already organised by its own association');
export const coorganiserAlreadyBody = () =>
  refusalBody(409, COORGANISER_ALREADY, 'This association already co-organises this event');
export const proposalKindUnknownBody = (kind: string) =>
  refusalBody(400, PROPOSAL_KIND_UNKNOWN, `Unknown proposal kind ${kind}`);
export const proposalKindMisaddressedBody = (kind: string, to: 'a person' | 'an association') =>
  refusalBody(400, PROPOSAL_KIND_MISADDRESSED, `Proposal kind ${kind} is addressed to ${to}`);
export const proposerNotAllowedBody = () =>
  refusalBody(403, PROPOSER_NOT_ALLOWED, 'You may not propose in this association name');
export const proposalAlreadyMadeBody = () =>
  refusalBody(409, PROPOSAL_ALREADY_MADE, 'This proposal has already been made');
export const proposalsViewForbiddenBody = () =>
  refusalBody(403, PROPOSALS_VIEW_FORBIDDEN, 'You may not see this association proposals');
export const proposalDecideForbiddenBody = () =>
  refusalBody(403, PROPOSAL_DECIDE_FORBIDDEN, 'You may not decide this proposal');
export const proposalNoReceiverBody = () =>
  refusalBody(409, PROPOSAL_NO_RECEIVER, 'This proposal has no receiving association');
export const proposalAlreadyDecidedBody = () =>
  refusalBody(409, PROPOSAL_ALREADY_DECIDED, 'This proposal has already been decided');
export const cotisationNotEnabledBody = () =>
  refusalBody(400, COTISATION_NOT_ENABLED, 'Cotisation is not enabled for this association');
export const cotisationTierUnknownBody = (tier: string) =>
  refusalBody(400, COTISATION_TIER_UNKNOWN, `Unknown cotisation tier "${tier}"`);
export const cotisationTierRequiredBody = () =>
  refusalBody(
    400,
    COTISATION_TIER_REQUIRED,
    'This association has no base tier - a tier must be chosen'
  );
