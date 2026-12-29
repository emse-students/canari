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
import { withoutAnyComments } from '$lib/styles/markupSources';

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
 * EVERY OTHER READ OF THIS TAB'S ROLE, per file, counted exactly: [count, what the reads decide].
 * Each is a decision the browser-wide worker must answer before the switch goes on - a tab that
 * runs no election would otherwise read as a leader. They are PR 4's work list (the host takes the
 * question) or PR 5's (deleted with the leader-tab model). A new read fails here; one removed
 * lowers its count in the same change.
 *
 * NONE of these routes a commit to the leader (that is a hand-over, and goes through the host).
 * Two refuse a commit without handing it over, and are the ones PR 4 must look at first:
 * commitRemoval.ts, forget.ts and departureCommitter.ts leave the commit to "a holder's next roster pass" in a
 * tab that is not the leader. They are not rerouted here: `!== 'leader'` is stricter than
 * `runsHere()` (it also refuses an undecided tab), so the host cannot answer it without changing
 * behaviour.
 */
const ROLE_READS_OWED: Record<string, [number, string]> = {
  'src/lib/components/layout/ChatBackgroundService.svelte': [
    4,
    'notepad migration on a follower; the anonymous answer copy drain (leader only: a post into "Mes notes", no commit); the call ring and the slow-link hint read the session flag',
  ],
  'src/lib/composables/session/promoteOfflineSession.ts': [1, 'offline promotion: leader only'],
  'src/lib/composables/session/sessionAuth.ts': [1, 'socket restore: leader only'],
  'src/lib/composables/session/sessionConnection.ts': [2, 'socket (re)connect: leader only'],
  'src/lib/composables/session/sessionWatchdogs.ts': [1, 'socket watchdog: leader only'],
  'src/lib/composables/useChatSession.svelte.ts': [1, 'push-token callback: leader only'],
  'src/lib/composables/useConversations.svelte.ts': [1, 'history replay skipped for a follower'],
  'src/lib/mls-client/initializeConnection.ts': [4, 'who opens the socket and the MLS client'],
  'src/lib/mls-client/tabLeaderLink.svelte.ts': [6, 'leader-link relay between tabs'],
  'src/lib/mls-client/tabMessageSync.ts': [8, 'leader broadcasts, followers apply: no commit'],
  'src/lib/services/CallService.ts': [1, 'a system-surface answer is dropped in a follower'],
  'src/lib/stores/pendingCallAccept.ts': [3, 'native answer file is drained by the leader'],
  'src/lib/stores/slowLink.svelte.ts': [1, 'follower-only hint'],
  'src/lib/utils/chat/outbox.ts': [
    13,
    'flush and take-write gates, election waits, cancel marks: rows, not commits',
  ],
  'src/lib/utils/chat/pinChange.ts': [1, 'message only: the decision is made by the host'],
  'src/lib/utils/chat/recovery.ts': [1, 'a follower does not pull the mailbox'],
  'src/lib/utils/graine/commitRemoval.ts': [
    3,
    'REFUSES a removal commit off the leader (see above)',
  ],
  'src/lib/utils/graine/departureCommitter.ts': [1, 'REFUSES a departure commit off the leader'],
  'src/lib/utils/graine/forget.ts': [
    2,
    'REFUSES a forget commit off the leader, and defers the owed forget to it (like commitRemoval)',
  ],
  'src/lib/utils/graine/repair.ts': [2, 'a follower asks for no seed'],
  'src/lib/utils/graine/salonReadGate.ts': [3, 'a follower does not wait for salon state'],
};
/** Where a role read is the definition, or moves with the service (PR 2). */
const ROLE_READS_ALLOWED = new Set([
  'src/lib/mls-client/mlsGestureHost.ts',
  'src/lib/mls-client/stateAuthority.ts',
  'src/lib/mls-client/tabLeader.ts',
  'src/lib/services/BaseMlsService.ts',
]);
/**
 * EVERY way a file learns this tab's role: the three accessors and the session's `isTabLeader`
 * property. A role held in a local binding (`const side = getTabLeadership()`) is caught at the
 * call that fills it, so no comparison shape can slip past.
 */
const ROLE_READ = /\b(getTabLeadership|getIsTabLeader|whenTabLeadershipDecided)\(|\.isTabLeader\b/g;

describe('every read of the tab role is owed to the host, and none is new', () => {
  it('matches the inventory exactly', () => {
    const found: Record<string, number> = {};
    for (const file of sourceFiles({
      under: 'src',
      extensions: ['ts', 'svelte'],
      tests: 'exclude',
    })) {
      if (ROLE_READS_ALLOWED.has(file.path)) continue;
      const n = (withoutAnyComments(file.text).match(ROLE_READ) ?? []).length;
      if (n > 0) found[file.path] = n;
    }
    expect(
      found,
      'route a new gesture through mlsGestureHost(); update the inventory when one goes'
    ).toEqual(Object.fromEntries(Object.entries(ROLE_READS_OWED).map(([f, [n]]) => [f, n])));
  });
});

describe('no gesture reads the two facts around the host', () => {
  it('only the allowed files name refusesCommitsHere or delegateCommitToLeader', () => {
    const offenders = sourceFiles({ under: 'src', extensions: ['ts', 'svelte'], tests: 'exclude' })
      .filter((file) => !(file.path in ALLOWED))
      .filter((file) =>
        /\b(refusesCommitsHere|delegateCommitToLeader)\b/.test(withoutAnyComments(file.text))
      )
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
        /\b(refusesCommitsHere|delegateCommitToLeader)\b/.test(withoutAnyComments(text ?? '')),
        `${path} no longer reads the facts: drop its allowance`
      ).toBe(true);
    }
  });
});

describe('every commit-bearing gesture a tab can hand over is handed over THROUGH the host', () => {
  const sources = sourceFiles({ under: 'src', extensions: ['ts', 'svelte'], tests: 'exclude' });
  const delegation = sources.find((f) => f.path === 'src/lib/utils/chat/tabCommitDelegation.ts');
  const union = withoutAnyComments(delegation?.text ?? '').split(
    'export type DelegatedCommitKind'
  )[0];
  const kinds = [...union.matchAll(/\bkind:\s*'([a-z-]+)'/g)].map((m) => m[1]);

  it('reads the kinds out of the delegation type, so a new kind cannot be missed', () => {
    // send (emit-frame), invite and remove (member add / remove / leave), the key-group entries
    // (key update and recovery of a group's keys), the creations: the gestures of the issue.
    expect(kinds).toEqual(
      expect.arrayContaining([
        'create-group',
        'create-self',
        'start-direct',
        'invite',
        'remove',
        'enter-community-key-group',
        'enter-salon-group',
        'emit-frame',
        'seal-salon-message',
        'note-missing-seeds',
      ])
    );
  });

  /**
   * THE LIMIT OF THIS SCAN, stated: it reads source text, not types. A kind is covered when a file
   * builds an op of that kind INLINE in the call (`handOver({ kind: 'x' ... })`), or builds it
   * anywhere in a file that also calls `handOver` / `enterKeyGroupOnGesture` (a builder, or an op
   * passed on as a variable). It proves that some caller of each kind exists and asks the host; it
   * cannot prove that a given op value reaches the host and not a second door - the offender scan
   * above closes that, since `delegateCommitToLeader` is named nowhere else.
   */
  it.each(kinds)(
    '%s: some caller asks the host (mlsGestureHost().handOver, or the key-group entry that does)',
    (kind) => {
      const inline = new RegExp(
        `(mlsGestureHost\\(\\)\\.handOver|enterKeyGroupOnGesture)\\(\\s*\\{[^}]{0,300}kind:\\s*'${kind}'`
      );
      const builds = new RegExp(`kind:\\s*'${kind}'`);
      const asksHost = /mlsGestureHost\(\)\.handOver\(|enterKeyGroupOnGesture\(/;
      const callers = sources
        .filter((f) => f.path !== 'src/lib/utils/chat/tabCommitDelegation.ts')
        .filter((f) => {
          const text = withoutAnyComments(f.text);
          return inline.test(text) || (builds.test(text) && asksHost.test(text));
        })
        .map((f) => f.path);
      expect(callers, `no gesture hands '${kind}' over through the host`).not.toEqual([]);
    }
  );
});
