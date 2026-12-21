import { ConflictException, NotFoundException } from '@nestjs/common';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { refusalBody } from './refusal-body';
import * as shared from './refusal-codes';
import { ASSOCIATION_REFUSALS, associationRefusal } from './association-refusal-codes';
import {
  ACCOUNT_RESTRICTED,
  ASSOCIATION_NOT_FOUND,
  COTISATION_TIER_UNKNOWN,
  PROPOSAL_ALREADY_DECIDED,
  associationNotFoundBody,
  canaquizDisabledBody,
  coorganiserAlreadyBody,
  coorganiserIsOwnerBody,
  cotisationNotEnabledBody,
  cotisationTierRequiredBody,
  eventNotFoundBody,
  gameNotFoundBody,
  playerNotFoundBody,
  answerNotFoundBody,
  userNotFoundBody,
  tagNotFoundBody,
  proposalNotFoundBody,
  quizNotFoundBody,
  spaceNotFoundBody,
  proposalKindUnknownBody,
  proposalKindMisaddressedBody,
  proposerNotAllowedBody,
  proposalAlreadyMadeBody,
  proposalsViewForbiddenBody,
  proposalDecideForbiddenBody,
  proposalNoReceiverBody,
  cotisationTierUnknownBody,
  proposalAlreadyDecidedBody,
  COMMENT_NOT_FOUND,
  MODERATION_RECORD_NOT_FOUND,
  REPORT_NOT_FOUND,
  commentNotFoundBody,
  moderationRecordNotFoundBody,
  mutedRefusalBody,
  reportNotFoundBody,
} from './refusal-codes';

/** The source files under `dir` that are not specs. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [path] : [];
  });
}

/** Every `throw new XxxException('a sentence')` of `source`: a refusal told by its prose alone. */
function proseThrows(source: string): string[] {
  // A no-argument built-in carries its generic reason phrase, no code; a project class (`ReviewCohortBoundaryException`) has its own.
  const bare =
    /(?:throw|return) new (?:BadRequest|Unauthorized|Forbidden|NotFound|Conflict|Gone|Unprocessable|InternalServerError|ServiceUnavailable|Http)Exception\(\s*(['"`][^'"`]*['"`]|)\s*\)/g;
  const prose =
    /(?:throw|return) new (?:BadRequest|Unauthorized|Forbidden|NotFound|Conflict|Gone|Unprocessable|InternalServerError|ServiceUnavailable|PayloadTooLarge|GatewayTimeout|Http)Exception\(\s*(['"`][^'"`]*['"`])/g;
  const found = new Set<string>();
  for (const m of source.matchAll(prose)) found.add(m[1]);
  for (const m of source.matchAll(bare)) found.add(m[1] || '(no argument)');
  return [...found];
}

describe('refusalBody', () => {
  it('repeats the status, so the client still reads the answer as the gateway', () => {
    expect(refusalBody(404, 'X', 'sentence')).toEqual({
      statusCode: 404,
      code: 'X',
      message: 'sentence',
    });
  });

  it('is the response of the exception it is thrown in, status and code together', () => {
    const e = new ConflictException(refusalBody(409, 'FOLLOW_CHANGED', 'changed'));
    expect(e.getStatus()).toBe(409);
    expect(e.getResponse()).toMatchObject({ statusCode: 409, code: 'FOLLOW_CHANGED' });
  });

  it('names the shared refusals by code, each with the status its exception class carries', () => {
    expect(mutedRefusalBody()).toMatchObject({ statusCode: 403, code: ACCOUNT_RESTRICTED });
    expect(commentNotFoundBody()).toMatchObject({ statusCode: 404, code: COMMENT_NOT_FOUND });
    expect(reportNotFoundBody()).toMatchObject({ statusCode: 404, code: REPORT_NOT_FOUND });
    expect(moderationRecordNotFoundBody()).toMatchObject({
      statusCode: 404,
      code: MODERATION_RECORD_NOT_FOUND,
    });
    expect(new NotFoundException(commentNotFoundBody()).getStatus()).toBe(404);
  });
});

describe('the third-slice bodies', () => {
  it('keep the status of their exception class and the site sentence for logs', () => {
    expect(associationNotFoundBody()).toEqual({
      statusCode: 404,
      code: ASSOCIATION_NOT_FOUND,
      message: 'Association not found',
    });
    expect(associationNotFoundBody('Parent association not found').message).toBe(
      'Parent association not found'
    );
    expect(proposalAlreadyDecidedBody()).toMatchObject({
      statusCode: 409,
      code: PROPOSAL_ALREADY_DECIDED,
    });
    expect(cotisationTierUnknownBody('gold')).toMatchObject({
      statusCode: 400,
      code: COTISATION_TIER_UNKNOWN,
      message: 'Unknown cotisation tier "gold"',
    });
  });
});

describe('every builder of refusal-codes', () => {
  it.each([
    [associationNotFoundBody(), 404, 'ASSOCIATION_NOT_FOUND', 'Association not found'],
    [eventNotFoundBody(), 404, 'EVENT_NOT_FOUND', 'Event not found'],
    [spaceNotFoundBody(), 404, 'SPACE_NOT_FOUND', 'Space not found'],
    [quizNotFoundBody(), 404, 'QUIZ_NOT_FOUND', 'Quiz not found'],
    [gameNotFoundBody(), 404, 'GAME_NOT_FOUND', 'Game not found'],
    [playerNotFoundBody(), 404, 'PLAYER_NOT_FOUND', 'Player not found'],
    [answerNotFoundBody(), 404, 'ANSWER_NOT_FOUND', 'Answer not found'],
    [userNotFoundBody(), 404, 'USER_NOT_FOUND', 'Unknown user'],
    [tagNotFoundBody(), 404, 'TAG_NOT_FOUND', 'Tag not found'],
    [proposalNotFoundBody(), 404, 'PROPOSAL_NOT_FOUND', 'Proposal not found'],
    [canaquizDisabledBody(), 404, 'CANAQUIZ_DISABLED', 'CanaQuiz is not available'],
    [
      coorganiserIsOwnerBody(),
      400,
      'COORGANISER_IS_OWNER',
      'An event is already organised by its own association',
    ],
    [
      coorganiserAlreadyBody(),
      409,
      'COORGANISER_ALREADY',
      'This association already co-organises this event',
    ],
    [proposalKindUnknownBody('k'), 400, 'PROPOSAL_KIND_UNKNOWN', 'Unknown proposal kind k'],
    [
      proposalKindMisaddressedBody('k', 'a person'),
      400,
      'PROPOSAL_KIND_MISADDRESSED',
      'Proposal kind k is addressed to a person',
    ],
    [
      proposerNotAllowedBody(),
      403,
      'PROPOSER_NOT_ALLOWED',
      'You may not propose in this association name',
    ],
    [
      proposalAlreadyMadeBody(),
      409,
      'PROPOSAL_ALREADY_MADE',
      'This proposal has already been made',
    ],
    [
      proposalsViewForbiddenBody(),
      403,
      'PROPOSALS_VIEW_FORBIDDEN',
      'You may not see this association proposals',
    ],
    [
      proposalDecideForbiddenBody(),
      403,
      'PROPOSAL_DECIDE_FORBIDDEN',
      'You may not decide this proposal',
    ],
    [
      proposalNoReceiverBody(),
      409,
      'PROPOSAL_NO_RECEIVER',
      'This proposal has no receiving association',
    ],
    [
      proposalAlreadyDecidedBody(),
      409,
      'PROPOSAL_ALREADY_DECIDED',
      'This proposal has already been decided',
    ],
    [
      cotisationNotEnabledBody(),
      400,
      'COTISATION_NOT_ENABLED',
      'Cotisation is not enabled for this association',
    ],
    [
      cotisationTierUnknownBody('gold'),
      400,
      'COTISATION_TIER_UNKNOWN',
      'Unknown cotisation tier "gold"',
    ],
    [
      cotisationTierRequiredBody(),
      400,
      'COTISATION_TIER_REQUIRED',
      'This association has no base tier - a tier must be chosen',
    ],
  ])('%#: status, code and sentence', (body, statusCode, code, message) => {
    expect(body).toEqual({ statusCode, code, message });
  });
});

describe('every refusal of the associations area', () => {
  const rows = Object.entries(ASSOCIATION_REFUSALS);

  it.each(rows)('%s: status, code and sentence', (code, [status, sentence]) => {
    expect(associationRefusal(code as keyof typeof ASSOCIATION_REFUSALS)).toEqual({
      statusCode: status,
      code,
      message: sentence,
    });
  });

  it('keeps a site sentence for logs without moving the code', () => {
    expect(associationRefusal('LOGO_TOO_LARGE', 'Logo must be at most 5 bytes')).toEqual({
      statusCode: 400,
      code: 'LOGO_TOO_LARGE',
      message: 'Logo must be at most 5 bytes',
    });
  });

  it('never reuses a code of the shared registry, and carries a status an exception can', () => {
    const sharedCodes = new Set<string>(
      Object.values(shared).filter((v) => typeof v === 'string') as string[]
    );
    for (const [code, [status]] of rows) {
      expect(sharedCodes.has(code)).toBe(false);
      expect([400, 403, 404, 409, 413, 500, 503]).toContain(status);
    }
  });
});

describe('refusals told by prose alone', () => {
  it('control: the scan finds a bare sentence and ignores a coded body', () => {
    expect(proseThrows("throw new NotFoundException('Gone');")).toEqual(["'Gone'"]);
    expect(proseThrows('throw new NotFoundException(refusalBody(404, C, "m"));')).toEqual([]);
    expect(proseThrows('throw new ForbiddenException({ code: X });')).toEqual([]);
    expect(proseThrows("return new NotFoundException('Gone');")).toEqual(["'Gone'"]);
    expect(proseThrows('throw new NotFoundException();')).toEqual(['(no argument)']);
    expect(proseThrows("throw new ReviewCohortBoundaryException('Typed already.');")).toEqual([]);
    expect(proseThrows('return new ConflictException( );')).toEqual(['(no argument)']);
  });

  // The areas whose refusals are all coded. A new bare sentence here is a refusal no client can tell
  // from another; give it a code (`refusal-codes.ts`, `FOLLOW_CODES`) and build it with `refusalBody`.
  it.each([
    'follows',
    'moderation',
    'coorganisation',
    'proposals',
    'canaquiz',
    'spaces',
    'users',
    'read-grants',
    'associations',
  ])('%s throws no bare sentence', (area) => {
    const offenders = sources(join(__dirname, '..', area)).flatMap((file) =>
      proseThrows(readFileSync(file, 'utf8')).map((sentence) => `${file}: ${sentence}`)
    );
    expect(offenders).toEqual([]);
  });
});
