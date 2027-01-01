import { ConflictException, HttpStatus, NotFoundException } from '@nestjs/common';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { refusalBody } from './refusal-body';
import { closing, exceptionSites, splitTop, ternaryBranches } from './refusal-scan';
import * as shared from './refusal-codes';
import { ASSOCIATION_REFUSALS, associationRefusal } from './association-refusal-codes';
import { FORM_REFUSALS, formAreaRefusal } from './form-refusal-codes';
import { ADMIN_QUEUE_REFUSALS, adminQueueRefusal } from './admin-queue-refusal-codes';
import {
  CHANNEL_DIRECT_CODES,
  CHANNEL_REFUSALS,
  channelAreaRefusal,
} from './channel-refusal-codes';
import { INTERNAL_REFUSALS, internalAreaRefusal } from './internal-refusal-codes';
import { MINESWEEPER_REFUSALS, minesweeperAreaRefusal } from './minesweeper-refusal-codes';
import { POST_REFUSALS, postAreaRefusal } from './post-refusal-codes';
import { PRICING_REFUSALS, pricingAreaRefusal } from './pricing-refusal-codes';
import { PUBLIC_REFUSALS, publicAreaRefusal } from './public-refusal-codes';
import { communityRefusal, permissionMissingRefusal } from '../channels/community-refusals';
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

/** Every area registry, keyed by the name of the builder that reads it. */
const AREA_REGISTRIES: Record<string, Record<string, readonly [number, string]>> = {
  associationRefusal: ASSOCIATION_REFUSALS,
  formAreaRefusal: FORM_REFUSALS,
  postAreaRefusal: POST_REFUSALS,
  channelAreaRefusal: CHANNEL_REFUSALS,
  internalAreaRefusal: INTERNAL_REFUSALS,
  minesweeperAreaRefusal: MINESWEEPER_REFUSALS,
  pricingAreaRefusal: PRICING_REFUSALS,
  publicAreaRefusal: PUBLIC_REFUSALS,
  adminQueueRefusal: ADMIN_QUEUE_REFUSALS,
};

/**
 * The builders whose result is a coded refusal body, by name: the generic ones, the community
 * module's, the area builders, and every `xxxBody` function `refusal-codes.ts` exports (the same
 * list `BUILDER_STATUS` reads). Each is a REAL function (the table below is built from the imports),
 * so a `fooBody()` that is none of them is not a refusal builder: a sentence can hide behind any name.
 */
const BUILDER_NAMES = new Set<string>([
  ...Object.keys({
    refusalBody,
    associationRefusal,
    formAreaRefusal,
    postAreaRefusal,
    channelAreaRefusal,
    internalAreaRefusal,
    minesweeperAreaRefusal,
    pricingAreaRefusal,
    publicAreaRefusal,
    adminQueueRefusal,
    communityRefusal,
    permissionMissingRefusal,
  }),
  ...Object.entries(shared)
    .filter(([name, v]) => name.endsWith('Body') && typeof v === 'function')
    .map(([name]) => name),
]);

/**
 * Whether one exception argument is a coded refusal body: a call of a REAL builder, an object
 * literal with `code` AND `statusCode` as TOP-LEVEL keys (`code: X` or the shorthand `code`) or
 * spreading such a builder, or a ternary whose two branches both are. A `code` inside a sentence or a nested
 * `details` object does not count.
 */
function isCodedArgument(raw: string): boolean {
  const arg = raw.trim();
  const call = arg.match(/^(\w+)\(/);
  if (call && BUILDER_NAMES.has(call[1]) && closing(arg, call[0].length - 1) === arg.length - 1) {
    return true;
  }
  if (arg.startsWith('{') && closing(arg, 0) === arg.length - 1) {
    const entries = splitTop(arg.slice(1, -1), ',').map((e) => e.trim());
    if (
      entries.some(
        (e) => /^\.\.\.(\w+)\(/.test(e) && BUILDER_NAMES.has(e.match(/^\.\.\.(\w+)/)![1])
      )
    )
      return true;
    // A bare literal repeats the status like a builder does: without `statusCode` a client reads the
    // body of a destructive 404 or 403 as the gateway's (`refusalOrigin`, see refusal-body.ts).
    const hasKey = (name: string) => entries.some((e) => new RegExp(`^${name}\\s*(?::|$)`).test(e));
    return hasKey('code') && hasKey('statusCode');
  }
  const branches = ternaryBranches(arg);
  return branches !== undefined && branches.every(isCodedArgument);
}

/**
 * Every `new XxxException(arg)` of `source` whose first argument is NOT a coded refusal (see
 * {@link isCodedArgument}). A string, a template, an identifier, a local or no argument at all is a
 * refusal told by its prose alone, or by a value no reader can see a code in. `new HttpException(body,
 * status)` is judged by its body. ANY `\w+Exception` counts but a project class found by `extends`
 * (it has its own code), so a built-in class nobody listed cannot slip through.
 */
function proseThrows(source: string): string[] {
  const found = new Set<string>();
  for (const { className, first } of exceptionSites(source)) {
    if (PROJECT_CLASSES.has(className)) continue;
    if (first !== '' && isCodedArgument(first)) continue;
    found.add(first === '' ? '(no argument)' : first.split('\n')[0].slice(0, 60));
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
  for (const [builder, registry] of Object.entries(AREA_REGISTRIES)) {
    const site = new RegExp(`new (\\w+Exception)\\(\\s*${builder}\\(\\s*'(\\w+)'`, 'g');
    for (const m of source.matchAll(site)) {
      const row = registry[m[2]];
      const tail = source.slice(m.index + m[0].length, m.index + m[0].length + 400).split(';')[0];
      const status = m[1] === 'HttpException' ? httpExceptionStatus(tail) : CLASS_STATUS[m[1]];
      if (status !== row?.[0]) out.push(`${m[1]}(${m[2]}) vs ${row?.[0]}`);
    }
  }
  // `refusalBody(409, ...)` names its status itself: the exception class must be the same.
  for (const m of source.matchAll(/new (\w+Exception)\(\s*refusalBody\(\s*(\d{3})\b/g)) {
    // new HttpException(body, status) carries its status in its second argument.
    const tail = source.slice(m.index + m[0].length, m.index + m[0].length + 400).split(';')[0];
    const status =
      m[1] === 'HttpException'
        ? (httpExceptionStatus(tail) ?? Number(tail.match(/,\s*(\d{3})\s*\)/)?.[1]))
        : CLASS_STATUS[m[1]];
    if (status !== Number(m[2])) out.push(`${m[1]}(refusalBody ${m[2]})`);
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
      expect([400, 403, 404, 409, 410, 413, 500, 503]).toContain(status);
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
      expect([400, 403, 404, 409, 410, 413, 429, 500, 502]).toContain(status);
    }
  });
});

describe('every area registry', () => {
  const builders: Record<string, (code: never, message?: string) => unknown> = {
    associationRefusal: associationRefusal as never,
    formAreaRefusal: formAreaRefusal as never,
    postAreaRefusal: postAreaRefusal as never,
    channelAreaRefusal: channelAreaRefusal as never,
    internalAreaRefusal: internalAreaRefusal as never,
    minesweeperAreaRefusal: minesweeperAreaRefusal as never,
    pricingAreaRefusal: pricingAreaRefusal as never,
    publicAreaRefusal: publicAreaRefusal as never,
    adminQueueRefusal: adminQueueRefusal as never,
  };
  const rows = Object.entries(AREA_REGISTRIES).flatMap(([builder, registry]) =>
    Object.entries(registry).map(([code, row]) => [builder, code, row] as const)
  );

  it.each(rows)('%s %s: status, code and sentence', (builder, code, [status, sentence]) => {
    expect(builders[builder](code as never)).toEqual({
      statusCode: status,
      code,
      message: sentence,
    });
  });

  it('keeps a site sentence for logs without moving the code', () => {
    expect(postAreaRefusal('POST_NOT_FOUND', 'Post 12 not found')).toEqual({
      statusCode: 404,
      code: 'POST_NOT_FOUND',
      message: 'Post 12 not found',
    });
  });

  it('no code is in two registries, nor repeats a shared constant', () => {
    const sharedCodes = new Set<string>(
      Object.values(shared).filter((v) => typeof v === 'string') as string[]
    );
    const seen = new Map<string, string>();
    for (const [builder, code, [status]] of rows) {
      expect(`${code} also in ${seen.get(code)}`).toBe(`${code} also in undefined`);
      seen.set(code, builder);
      expect(sharedCodes.has(code)).toBe(false);
      expect([400, 401, 403, 404, 409, 410, 413, 429, 500, 502, 503]).toContain(status);
    }
  });

  it('the codes told with refusalBody directly are unique too', () => {
    const registered = new Set(rows.map(([, code]) => code));
    const sharedCodes = new Set<string>(
      Object.values(shared).filter((v) => typeof v === 'string') as string[]
    );
    expect(new Set(CHANNEL_DIRECT_CODES).size).toBe(CHANNEL_DIRECT_CODES.length);
    for (const code of CHANNEL_DIRECT_CODES) {
      expect(`${code} registered: ${registered.has(code)}`).toBe(`${code} registered: false`);
      expect(sharedCodes.has(code)).toBe(false);
    }
  });

  it('control: the builders of the module that predate the registries are known too', () => {
    expect(BUILDER_NAMES.has('communityRefusal')).toBe(true);
    expect(BUILDER_NAMES.has('permissionMissingRefusal')).toBe(true);
    expect(BUILDER_NAMES.has('fooBody')).toBe(false);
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
    expect(
      statusMismatches("throw new ConflictException(postAreaRefusal('POST_NOT_FOUND'));")
    ).toHaveLength(1);
    expect(
      statusMismatches("throw new NotFoundException(postAreaRefusal('POST_NOT_FOUND'));")
    ).toEqual([]);
    expect(statusMismatches("throw new NotFoundException(refusalBody(409, 'X'));")).toHaveLength(1);
    expect(statusMismatches("throw new ConflictException(refusalBody(409, 'X'));")).toEqual([]);
  });

  it('holds at every site of the service', () => {
    const offenders = sources(join(__dirname, '..')).flatMap((file) =>
      statusMismatches(readFileSync(file, 'utf8')).map((m) => `${file}: ${m}`)
    );
    expect(offenders).toEqual([]);
  });
});

/**
 * The files of a guarded directory whose refusal stays uncoded ON PURPOSE, each with its reason.
 * `internal-secret.util.ts` is the shared-secret check of the internal routes: three services keep a
 * byte-identical copy (`duplicates` in `local-ci` compares them), so it cannot import this service's
 * registry, and a refused secret is an attack surface that says nothing useful.
 */
const UNCODED_ON_PURPOSE = new Set(['internal/internal-secret.util.ts']);

describe('refusals told by prose alone', () => {
  it('the uncoded files are exactly one empty Forbidden each, so the exemption cannot grow', () => {
    for (const file of UNCODED_ON_PURPOSE) {
      const source = readFileSync(join(__dirname, '..', file), 'utf8');
      expect(proseThrows(source)).toEqual(['(no argument)']);
      expect(exceptionSites(source).map((x) => x.className)).toEqual(['ForbiddenException']);
    }
  });

  it('control: the scan finds a bare sentence and ignores a coded body', () => {
    expect(proseThrows("throw new NotFoundException('Gone');")).toEqual(["'Gone'"]);
    expect(proseThrows('throw new NotFoundException(refusalBody(404, C, "m"));')).toEqual([]);
    expect(proseThrows('throw new ForbiddenException({ statusCode: 409, code: X });')).toEqual([]);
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
    // A local is no longer trusted by its name, in any file: the builder is thrown directly.
    expect(proseThrows('throw new ConflictException(disabled);')).toEqual(['disabled']);
    expect(proseThrows("throw new ConflictException(formAreaRefusal('X'));")).toEqual([]);
    expect(proseThrows('throw new ConflictException(eventNotFoundBody());')).toEqual([]);
    expect(proseThrows("throw new ConflictException(communityRefusal(X, 'm'));")).toEqual([]);
    expect(
      proseThrows("throw new ConflictException({ ...associationRefusal('X'), a: 1 });")
    ).toEqual([]);
    expect(
      proseThrows(
        'throw new ConflictException(a === b ? { statusCode: 409, code: X } : { statusCode: 409, code: Y });'
      )
    ).toEqual([]);
    expect(proseThrows('throw new ConflictException({ statusCode: 400, code, message });')).toEqual(
      []
    );
    expect(
      proseThrows('throw new ConflictException({ message: m, statusCode: 409, code: X });')
    ).toEqual([]);
  });

  it('control: a sentence that only MENTIONS a code, or hides it deeper, is still a bare sentence', () => {
    expect(proseThrows("throw new BadRequestException({ message: 'invalid code' });")).toEqual([
      "{ message: 'invalid code' }",
    ]);
    expect(proseThrows("throw new BadRequestException({ message: 'code' });")).toEqual([
      "{ message: 'code' }",
    ]);
    expect(
      proseThrows("throw new BadRequestException({ message: 'm', details: { code } });")
    ).toEqual(["{ message: 'm', details: { code } }"]);
    expect(
      proseThrows(
        "throw new BadRequestException({ message: 'm', details: { statusCode: 409, code: X } });"
      )
    ).toEqual(["{ message: 'm', details: { statusCode: 409, code: X } }"]);
    // A spread of something that is not a builder carries no code either.
    expect(proseThrows('throw new BadRequestException({ ...base, a: 1 });')).toEqual([
      '{ ...base, a: 1 }',
    ]);
  });

  it('control: a literal with a code but no statusCode is not a coded body', () => {
    expect(proseThrows("throw new ConflictException({ code: X, message: 'm' });")).toEqual([
      "{ code: X, message: 'm' }",
    ]);
    expect(proseThrows('throw new ConflictException({ code, message });')).toEqual([
      '{ code, message }',
    ]);
    expect(proseThrows('throw new ConflictException({ statusCode: 409, message: m });')).toEqual([
      '{ statusCode: 409, message: m }',
    ]);
    expect(proseThrows('throw new ConflictException({ statusCode, code });')).toEqual([]);
    expect(
      proseThrows(
        "throw new HttpException({ code: X, message: 'm' }, HttpStatus.TOO_MANY_REQUESTS);"
      )
    ).toEqual(["{ code: X, message: 'm' }"]);
  });

  it('control: a multi-line argument is read whole, by balanced brackets', () => {
    expect(
      proseThrows(
        "throw new ConflictException(\n  refusalBody(\n    409,\n    'X',\n    'a (b) sentence'\n  )\n);"
      )
    ).toEqual([]);
    expect(
      proseThrows(
        "throw new ConflictException(\n  {\n    statusCode: 409,\n    code: X,\n    message: 'm',\n  }\n);"
      )
    ).toEqual([]);
    expect(
      proseThrows("throw new ConflictException(\n  {\n    message: 'code: (x)',\n  }\n);")
    ).toEqual(['{']);
    // The code of a later statement does not rescue an uncoded argument.
    expect(
      proseThrows(
        "throw new ConflictException('Gone');\nconst ok = { statusCode: 409, code: X, message: 'm' };"
      )
    ).toEqual(["'Gone'"]);
  });

  it('control: new HttpException(body, status) is judged by its body', () => {
    expect(proseThrows("throw new HttpException('x', 429);")).toEqual(["'x'"]);
    expect(proseThrows("throw new HttpException('x', HttpStatus.TOO_MANY_REQUESTS);")).toEqual([
      "'x'",
    ]);
    expect(proseThrows("throw new HttpException(formAreaRefusal('X'), 429);")).toEqual([]);
    expect(
      proseThrows(
        "throw new HttpException({ statusCode: 409, code: X, message: 'm' }, HttpStatus.TOO_MANY_REQUESTS);"
      )
    ).toEqual([]);
  });

  it('control: a ternary is coded only when BOTH branches are, whatever follows it', () => {
    // Coded first, prose second.
    expect(
      proseThrows("throw new BadRequestException(a ? { statusCode: 409, code: X } : 'Two');")
    ).toEqual(["a ? { statusCode: 409, code: X } : 'Two'"]);
    // Prose first, coded second.
    expect(
      proseThrows("throw new BadRequestException(a ? 'One' : { statusCode: 409, code: Y });")
    ).toEqual(["a ? 'One' : { statusCode: 409, code: Y }"]);
    // A `:` and a code literal of LATER code must not be taken for the second branch.
    expect(
      proseThrows(
        "throw new BadRequestException(a ? { statusCode: 409, code: X } : 'Two');\nconst o = { b: 1 };\nx({ code: Z });"
      )
    ).toEqual(["a ? { statusCode: 409, code: X } : 'Two'"]);
    expect(proseThrows("throw new BadRequestException(a ? b(1) : c.d ? 'x' : 'y');")).toEqual([
      "a ? b(1) : c.d ? 'x' : 'y'",
    ]);
    // A nested ternary whose branches are all coded passes.
    expect(
      proseThrows(
        'throw new BadRequestException(a ? { statusCode: 409, code: X } : b ? eventNotFoundBody() : { statusCode: 409, code: Y });'
      )
    ).toEqual([]);
  });

  it('control: a Body-named function is a builder only when it really is one', () => {
    expect(proseThrows("throw new NotFoundException(fooBody('Gone'));")).toEqual([
      "fooBody('Gone')",
    ]);
    expect(proseThrows("throw new NotFoundException(xyzBody('a'));")).toEqual(["xyzBody('a')"]);
    expect(proseThrows('throw new NotFoundException(eventNotFoundBody());')).toEqual([]);
    expect(proseThrows("throw new NotFoundException({ ...fooBody('a'), n: 1 });")).toEqual([
      "{ ...fooBody('a'), n: 1 }",
    ]);
    // A real builder name followed by more code is not the whole argument.
    expect(proseThrows("throw new NotFoundException(eventNotFoundBody() + 'x');")).toEqual([
      "eventNotFoundBody() + 'x'",
    ]);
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
    'posts',
    'channels',
    'internal',
    'minesweeper',
    'pricing',
    'public',
    'admin-queues',
  ])('%s throws no bare sentence', (area) => {
    const offenders = sources(join(__dirname, '..', area))
      .filter(
        (file) => !UNCODED_ON_PURPOSE.has(relative(join(__dirname, '..'), file).replace(/\\/g, '/'))
      )
      .flatMap((file) =>
        proseThrows(readFileSync(file, 'utf8')).map((sentence) => `${file}: ${sentence}`)
      );
    expect(offenders).toEqual([]);
  });
});
