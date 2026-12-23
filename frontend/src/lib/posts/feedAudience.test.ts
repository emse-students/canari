import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verdictFromAnswer } from './feedAudience';

/**
 * THE FEED AUDIENCE RULE IS STATED ONCE, ON THE SERVER, AND THE CLIENT ONLY ASKS IT (WP6b).
 *
 * "ICM students, plus global admins" was written out twice in the routes - the same eleven lines,
 * the same two `catch` branches, the same redirect - and announcing posts made the server need the
 * rule as well. Three copies of one decision in two languages is the point at which the decision
 * stops being changeable, so the two client copies became `redirectIfNotFeedAudience` and this
 * fails if either comes back.
 *
 * A SOURCE GUARD AND NOT A BEHAVIOUR TEST, deliberately. What went wrong was never that one copy
 * behaved differently on the day it was written - it is that a later edit reaches one copy. Only
 * reading the source can see that.
 *
 * The routes dir comes from `process.cwd()` and not from `import.meta.url`: under Vite this
 * module's `import.meta.url` is not a `file:` URL, so `fileURLToPath` throws and `.pathname`
 * yields a plausible-but-wrong `/F:/src/routes`. `sessionExpiredRelease.test.ts` records the same
 * trap.
 */
const ROUTES = join(process.cwd(), 'src/routes');

// The post page is NOT gated (owner, 2026-12-23): a post opens by its link outside the feed's audience.
const GATED = ['posts/+page.ts'];

describe('the feed audience gate', () => {
  it.each(GATED)('%s asks the helper rather than restating the rule', (route) => {
    const source = readFileSync(join(ROUTES, route), 'utf8');
    expect(source).toContain('redirectIfNotFeedAudience');
    // The rule itself - the formation string and the redirect target - belongs to the helper.
    expect(source).not.toContain("'ICM'");
    expect(source).not.toContain("goto('/chat'");
  });

  it('leaves the single-post page to the server: a link opens outside the feed audience', () => {
    const source = readFileSync(join(ROUTES, 'posts/[postId]/+page.ts'), 'utf8');
    expect(source).not.toContain('redirectIfNotFeedAudience');
  });

  it('is the only place in the routes that decides who may see the feed', () => {
    // `formation === 'ICM'` appears legitimately elsewhere (a profile form, a filter); what must
    // not reappear is the PAIR of that test and the redirect it used to guard.
    const offenders = GATED.filter((route) => {
      const source = readFileSync(join(ROUTES, route), 'utf8');
      return /formation\s*!==\s*'ICM'/.test(source);
    });
    expect(offenders).toEqual([]);
  });

  it('names no formation at all: the rule is the server one, asked through the audience endpoint', () => {
    // WP6b: the client used to decide from `profile.formation === 'ICM'`. The rule is now spaces
    // and memberships, which the client cannot see, so any formation literal back in the helper is
    // a second copy of the rule coming back.
    const helper = readFileSync(join(process.cwd(), 'src/lib/posts/feedAudience.ts'), 'utf8');
    expect(helper).not.toMatch(/'ICM'|formation\s*===/);
    expect(helper).toContain('fetchFeedAudience');
  });
});

/**
 * THE ANSWER IS A BEHAVIOUR TEST, BECAUSE A WRONG READING EJECTS A READER.
 *
 * Only a boolean `inAudience` is a statement about the reader. Anything else - a body of another
 * shape, a proxy's HTML page parsed into nothing - must leave the remembered verdict alone, or a
 * reader on a captive portal is sent out of the feed.
 */
describe('what the server answer says about the reader', () => {
  it.each([
    [{ inAudience: true }, true],
    [{ inAudience: false }, false],
  ])('reads %j as %s', (body, verdict) => {
    expect(verdictFromAnswer(body)).toBe(verdict);
  });

  it.each([[null], [undefined], ['true'], [{}], [{ inAudience: 'true' }], [{ inAudience: 1 }]])(
    'says nothing about the reader for %j',
    (body) => {
      expect(verdictFromAnswer(body)).toBeNull();
    }
  );
});
