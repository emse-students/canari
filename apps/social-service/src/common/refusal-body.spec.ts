import { ConflictException, HttpStatus, NotFoundException } from '@nestjs/common';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { refusalBody } from './refusal-body';
import * as shared from './refusal-codes';
import { ASSOCIATION_REFUSALS, associationRefusal } from './association-refusal-codes';
import { FORM_REFUSALS, formAreaRefusal } from './form-refusal-codes';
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

/** Every class that extends a built-in exception: it carries its own code, so it is not a bare sentence. */
const PROJECT_CLASSES = new Set(
  sources(join(__dirname, '..')).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/class (\w+Exception) extends/g)].map((m) => m[1])
  )
);

/** The builders whose result is a coded refusal body. */
const BUILDER_CALL = /^(?:refusalBody|associationRefusal|formAreaRefusal|\w+Body)\(/;

/**
 * Locals that hold a coded body built a few lines above (a typed refusal returned by a function, or a
 * `{ code, message }` literal chosen by a branch), per file under `src/`. An identifier anywhere
 * else is flagged: it is a value no reader can see a code in.
 */
const CODED_LOCALS: Record<string, string[]> = {
  'associations/poster.service.ts': ['payload'],
  'associations/products.service.ts': ['refusal'],
  'forms/forms.service.ts': ['disabled', 'refusal'],
  'forms/product-grid.ts': ['body'],
};

/**
 * Every `new XxxException(arg)` of `source` whose argument is NOT a coded refusal: the only good
 * argument is a builder call (`refusalBody`, `xxxBody`, `associationRefusal`, `formAreaRefusal`) or
 * an object literal naming its `code`. A string, a template, an identifier or no argument at all is
 * a refusal told by its prose alone (or by a value no reader can see a code in). ANY `\w+Exception`
 * counts but a project class found by `extends` (it has its own code), so a built-in class nobody
 * listed cannot slip through.
 */
function proseThrows(source: string, file = ''): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(/new (\w+Exception)\(\s*/g)) {
    if (PROJECT_CLASSES.has(m[1])) continue;
    const rest = source.slice(m.index + m[0].length);
    if (BUILDER_CALL.test(rest)) continue;
    if (rest.startsWith('{') && /\bcode\b/.test(rest.slice(0, 300))) continue;
    // `{ ...associationRefusal('X', 'detail'), extra }`: a builder body with fields the client reads.
    if (/^\{\s*\.\.\.(?:refusalBody|associationRefusal|formAreaRefusal|\w+Body)\(/.test(rest))
      continue;
    // `cond ? CODED : CODED`: both branches a builder call or a coded object literal.
    const coded = String.raw`(?:\{\s*code\b|(?:refusalBody|associationRefusal|formAreaRefusal|\w+Body)\()`;
    if (new RegExp(String.raw`^[\w.' =!\s]+\?\s*${coded}[\s\S]{0,700}?:\s*${coded}`).test(rest))
      continue;
    const identifier = rest.match(/^(\w+)\)/)?.[1];
    if (identifier && CODED_LOCALS[file.replace(/\\/g, '/')]?.includes(identifier)) continue;
    found.add(
      rest.startsWith(')')
        ? '(no argument)'
        : rest
            .slice(0, 60)
            .split('\n')[0]
            .replace(/\)?;?$/, '')
    );
  }
  return [...found];
}

/** The status each built-in exception class carries. */
const CLASS_STATUS: Record<string, number> = {
  BadRequestException: 400,
  UnauthorizedException: 401,
  ForbiddenException: 403,
  NotFoundException: 404,
  ConflictException: 409,
  GoneException: 410,
  PayloadTooLargeException: 413,
  UnprocessableEntityException: 422,
  InternalServerErrorException: 500,
  BadGatewayException: 502,
  ServiceUnavailableException: 503,
  GatewayTimeoutException: 504,
};

/** The status a `new HttpException(body, HttpStatus.X)` carries, read from its second argument. */
function httpExceptionStatus(call: string): number | undefined {
  const named = call.match(/HttpStatus\.(\w+)/)?.[1];
  return named === undefined ? undefined : (HttpStatus as unknown as Record<string, number>)[named];
}

/** The status each `xxxBody` builder of refusal-codes.ts answers (called with placeholder arguments). */
const BUILDER_STATUS = new Map<string, number>(
  Object.entries(shared)
    .filter(([name, v]) => name.endsWith('Body') && typeof v === 'function')
    .map(([name, fn]) => [
      name,
      (fn as (...a: string[]) => { statusCode: number })('x', 'a person').statusCode,
    ])
);

/**
 * Every site of `source` whose exception class carries another status than the body it is given:
 * `new NotFoundException(associationRefusal('X'))` with X a 400 row, or a `xxxBody()` builder of
 * another status. The status is the one thing a table row cannot check against its call site.
 */
function statusMismatches(source: string): string[] {
  const out: string[] = [];
  const registries: Array<[string, Record<string, readonly [number, string]>]> = [
    ['associationRefusal', ASSOCIATION_REFUSALS],
    ['formAreaRefusal', FORM_REFUSALS],
  ];
  for (const [builder, registry] of registries) {
    const site = new RegExp(`new (\\w+Exception)\\(\\s*${builder}\\(\\s*'(\\w+)'`, 'g');
    for (const m of source.matchAll(site)) {
      const row = registry[m[2]];
      const tail = source.slice(m.index + m[0].length, m.index + m[0].length + 400).split(';')[0];
      const status = m[1] === 'HttpException' ? httpExceptionStatus(tail) : CLASS_STATUS[m[1]];
      if (status !== row?.[0]) out.push(`${m[1]}(${m[2]}) vs ${row?.[0]}`);
    }
  }
  for (const m of source.matchAll(/new (\w+Exception)\(\s*(\w+Body)\(/g)) {
    const status = BUILDER_STATUS.get(m[2]);
    if (status !== undefined && CLASS_STATUS[m[1]] !== status)
      out.push(`${m[1]}(${m[2]}) vs ${status}`);
  }
  return out;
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

describe('every refusal of the forms area', () => {
  const rows = Object.entries(FORM_REFUSALS);

  it.each(rows)('%s: status, code and sentence', (code, [status, sentence]) => {
    expect(formAreaRefusal(code as keyof typeof FORM_REFUSALS)).toEqual({
      statusCode: status,
      code,
      message: sentence,
    });
  });

  it('keeps a site sentence for logs without moving the code', () => {
    expect(formAreaRefusal('EXPORT_LABEL_MISSING', 'export label "date" is missing')).toEqual({
      statusCode: 400,
      code: 'EXPORT_LABEL_MISSING',
      message: 'export label "date" is missing',
    });
  });

  it('never reuses a code of another registry, and carries a status an exception can', () => {
    const taken = new Set<string>([
      ...(Object.values(shared).filter((v) => typeof v === 'string') as string[]),
      ...Object.keys(ASSOCIATION_REFUSALS),
    ]);
    for (const [code, [status]] of rows) {
      expect(taken.has(code)).toBe(false);
      expect([400, 403, 404, 409, 410, 413, 429, 502]).toContain(status);
    }
  });
});

describe('the status of an exception matches the body it carries', () => {
  it('control: the scan finds a mismatch and accepts a match', () => {
    expect(
      statusMismatches("throw new NotFoundException(associationRefusal('MEMBER_ALREADY'));")
    ).toHaveLength(1);
    expect(
      statusMismatches("throw new BadRequestException(associationRefusal('MEMBER_ALREADY'));")
    ).toEqual([]);
    expect(statusMismatches('throw new ConflictException(eventNotFoundBody());')).toHaveLength(1);
    expect(statusMismatches('throw new NotFoundException(eventNotFoundBody());')).toEqual([]);
    expect(
      statusMismatches("throw new ConflictException(formAreaRefusal('FORM_NOT_FOUND'));")
    ).toHaveLength(1);
    expect(
      statusMismatches("throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));")
    ).toEqual([]);
    expect(
      statusMismatches(
        "throw new HttpException(formAreaRefusal('FILE_PENDING_LIMIT'), HttpStatus.BAD_GATEWAY);"
      )
    ).toHaveLength(1);
    expect(
      statusMismatches(
        "throw new HttpException(formAreaRefusal('FILE_PENDING_LIMIT'), HttpStatus.TOO_MANY_REQUESTS);"
      )
    ).toEqual([]);
  });

  it('holds at every site of the service', () => {
    const offenders = sources(join(__dirname, '..')).flatMap((file) =>
      statusMismatches(readFileSync(file, 'utf8')).map((m) => `${file}: ${m}`)
    );
    expect(offenders).toEqual([]);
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
    expect(proseThrows("throw new BadGatewayException('Upstream.');")).toEqual(["'Upstream.'"]);
    expect(proseThrows('return new ConflictException( );')).toEqual(['(no argument)']);
    // Only a builder is good: an identifier, a template, a ternary of sentences are all flagged.
    expect(proseThrows('throw new BadRequestException(PAYMENTS_DISABLED_MESSAGE);')).toEqual([
      'PAYMENTS_DISABLED_MESSAGE',
    ]);
    expect(proseThrows('throw new BadRequestException(`Tier ${k} exists`);')).toEqual([
      '`Tier ${k} exists`',
    ]);
    expect(proseThrows("throw new BadRequestException(a ? 'One' : 'Two');")).toEqual([
      "a ? 'One' : 'Two'",
    ]);
    expect(proseThrows('throw new ConflictException(refusal);')).toEqual(['refusal']);
    expect(proseThrows('throw new ConflictException(refusal);', 'forms/forms.service.ts')).toEqual(
      []
    );
    expect(proseThrows("throw new ConflictException(formAreaRefusal('X'));")).toEqual([]);
    expect(proseThrows("throw new ConflictException(xyzBody('a'));")).toEqual([]);
    expect(
      proseThrows("throw new ConflictException({ ...associationRefusal('X'), a: 1 });")
    ).toEqual([]);
    expect(
      proseThrows('throw new ConflictException(a === b ? { code: X } : { code: Y });')
    ).toEqual([]);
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
    'forms',
  ])('%s throws no bare sentence', (area) => {
    const offenders = sources(join(__dirname, '..', area)).flatMap((file) =>
      proseThrows(readFileSync(file, 'utf8'), relative(join(__dirname, '..'), file)).map(
        (sentence) => `${file}: ${sentence}`
      )
    );
    expect(offenders).toEqual([]);
  });
});
