/**
 * THE GESTURE HOST IS THE ONE SEAM (docs/wiki/frontend/mls-shared-worker.md, slice 3, PR 1).
 *
 * Two halves. The in-page host must be EXACTLY the leader-tab model it replaces: `runsHere()` is
 * `!refusesCommitsHere()` and `handOver` is `delegateCommitToLeader`, answer for answer. And no
 * gesture may read those two facts directly any more: the browser-wide worker becomes the host by
 * replacing this seam, and a call site that bypasses it would keep running the leader-tab model in
 * a tab that no longer holds the state. The guard reads the source, comments stripped.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sourceFiles } from '../../test/sourceTree';

const refuses = vi.fn<() => boolean>();
const leadership = vi.fn<() => string>();
const delegate = vi.fn();
vi.mock('$lib/mls-client/stateAuthority', () => ({ refusesCommitsHere: () => refuses() }));
vi.mock('$lib/mls-client/tabLeader', () => ({ getTabLeadership: () => leadership() }));
vi.mock('$lib/utils/chat/tabCommitDelegation', () => ({
  delegateCommitToLeader: (op: unknown) => delegate(op),
}));

const { mlsGestureHost } = await import('./mlsGestureHost');

beforeEach(() => {
  refuses.mockReset();
  leadership.mockReset();
  delegate.mockReset();
});

describe('the in-page gesture host is the leader-tab model, unchanged', () => {
  it('runs here exactly when this tab does not refuse commits', () => {
    refuses.mockReturnValue(false);
    expect(mlsGestureHost().runsHere()).toBe(true);
    refuses.mockReturnValue(true);
    expect(mlsGestureHost().runsHere()).toBe(false);
  });

  it('routes a gesture to the leader exactly when this tab follows - a leader promoted in place runs it', () => {
    leadership.mockReturnValue('follower');
    expect(mlsGestureHost().handsOver()).toBe(true);
    leadership.mockReturnValue('leader');
    // Promoted in place: it may not write, and still does not hand over (the service refuses, typed).
    refuses.mockReturnValue(true);
    expect(mlsGestureHost().handsOver()).toBe(false);
    leadership.mockReturnValue('undecided');
    expect(mlsGestureHost().handsOver()).toBe(false);
  });

  it('hands a gesture to the leader tab and answers its outcome by value', async () => {
    const outcome = { status: 'refused', reason: 'leader-gone' };
    delegate.mockResolvedValue(outcome);
    const op = { kind: 'remove', groupId: 'g', memberId: 'm' } as const;
    expect(await mlsGestureHost().handOver(op)).toBe(outcome);
    expect(delegate).toHaveBeenCalledWith(op);
  });

  it('is one host per document', () => {
    expect(mlsGestureHost()).toBe(mlsGestureHost());
    expect(mlsGestureHost().kind).toBe('in-page');
  });
});

/**
 * The files allowed to read the two facts directly, each with why. Anything else asks the host.
 */
const ALLOWED: Record<string, string> = {
  'src/lib/mls-client/mlsGestureHost.ts': 'the in-page host itself',
  'src/lib/mls-client/stateAuthority.ts': 'defines refusesCommitsHere',
  'src/lib/utils/chat/tabCommitDelegation.ts': 'defines delegateCommitToLeader',
  'src/lib/services/BaseMlsService.ts':
    "the MLS service's own write guards: they move with the service into the worker (slice 3, PR 2)",
  'src/lib/services/WebMlsService.ts':
    "the MLS service's own write guards: they move with the service into the worker (slice 3, PR 2)",
};

/**
 * The source without its comments, so a mention in prose is not a use: block, line and (in
 * `.svelte`) HTML comments. A `//` inside a string or regex literal is cut too, which can only
 * HIDE an offender on that line, never invent one; `.js`/`.mjs` sources are not scanned (none reads
 * the facts).
 */
function code(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/**
 * EVERY OTHER READ OF THIS TAB'S ROLE, per file, counted exactly. Each is a decision the
 * browser-wide worker must answer before the switch goes on - a tab that runs no election would
 * otherwise read as a leader. They are PR 4's work list (the host takes the question) or PR 5's (deleted with the
 * leader-tab model). A new read fails here; one removed lowers its count in the same change.
 */
const ROLE_READS_OWED: Record<string, number> = {
  'src/lib/components/layout/ChatBackgroundService.svelte': 1,
  'src/lib/composables/useConversations.svelte.ts': 1,
  'src/lib/services/CallService.ts': 1,
  'src/lib/stores/pendingCallAccept.ts': 1,
  'src/lib/utils/chat/outbox.ts': 2,
  'src/lib/utils/chat/recovery.ts': 1,
  'src/lib/utils/graine/commitRemoval.ts': 2,
  'src/lib/utils/graine/departureCommitter.ts': 1,
  'src/lib/utils/graine/repair.ts': 2,
  'src/lib/utils/graine/salonReadGate.ts': 3,
};
/** Where a role read is the definition, or moves with the service (PR 2). */
const ROLE_READS_ALLOWED = new Set([
  'src/lib/mls-client/mlsGestureHost.ts',
  'src/lib/mls-client/stateAuthority.ts',
  'src/lib/services/BaseMlsService.ts',
]);
const ROLE_READ = /getTabLeadership\(\)\s*(===|!==)\s*'(follower|leader)'/g;

describe('every read of the tab role is owed to the host, and none is new', () => {
  it('matches the inventory exactly', () => {
    const found: Record<string, number> = {};
    for (const file of sourceFiles({
      under: 'src',
      extensions: ['ts', 'svelte'],
      tests: 'exclude',
    })) {
      if (ROLE_READS_ALLOWED.has(file.path)) continue;
      const n = (code(file.text).match(ROLE_READ) ?? []).length;
      if (n > 0) found[file.path] = n;
    }
    expect(
      found,
      'route a new gesture through mlsGestureHost(); update the inventory when one goes'
    ).toEqual(ROLE_READS_OWED);
  });
});

describe('no gesture reads the two facts around the host', () => {
  it('only the allowed files name refusesCommitsHere or delegateCommitToLeader', () => {
    const offenders = sourceFiles({ under: 'src', extensions: ['ts', 'svelte'], tests: 'exclude' })
      .filter((file) => !(file.path in ALLOWED))
      .filter((file) => /\b(refusesCommitsHere|delegateCommitToLeader)\b/.test(code(file.text)))
      .map((file) => file.path);
    expect(offenders, 'ask mlsGestureHost() instead: runsHere() / handOver(op)').toEqual([]);
  });

  it('every allowed file still exists and still needs its allowance', () => {
    const files = new Map(
      sourceFiles({ under: 'src', extensions: ['ts', 'svelte'], tests: 'exclude' }).map((f) => [
        f.path,
        f.text,
      ])
    );
    for (const path of Object.keys(ALLOWED)) {
      const text = files.get(path);
      expect(text, `${path} is allow-listed but gone`).toBeDefined();
      expect(
        /\b(refusesCommitsHere|delegateCommitToLeader)\b/.test(code(text ?? '')),
        `${path} no longer reads the facts: drop its allowance`
      ).toBe(true);
    }
  });
});
