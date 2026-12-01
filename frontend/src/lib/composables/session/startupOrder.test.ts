/**
 * THE SOCKET OPENS BEFORE THE RESTORE, AND THAT ORDER IS THE WHOLE FIX.
 *
 * Measured on production 2026-09-15 from the user's own console: the app announced
 * `Initialised in WEB mode` at 22:24:17 and `[TAB] Leadership acquired (Web Locks)` at 22:24:39.
 * For those twenty-two seconds - the entire archive replay - the client had no socket, and
 * `settleBarrier` may only trust a completed pull while `mailboxEmptiedByAPull && isWsOpen()`. That
 * second half is correct and not the bug: with no socket the server can have queued a row since the
 * pull and nothing would have pushed it. The bug was that there was no socket. Twenty conversations
 * therefore meant twenty HTTP round trips, each answering `[PENDING] No pending MLS messages`.
 *
 * WHY THIS IS A SOURCE TEST, WHICH IS NOT A SHAPE ANYBODY SHOULD COPY. The property is an ORDER
 * between two statements inside `startSession`, a function that takes a live MLS client, a storage
 * backend, a device key and a gateway; there is no seam to observe it through that does not amount
 * to running a whole session. The order is the fix, it is one line's distance from being silently
 * undone by a later edit, and the two phase markers it reads are not decoration - they are the
 * benchmark's own names for these spans, already relied on by `catchupBenchmark`. So a crude test
 * that CAN fail is worth more here than an elegant one that does not exist.
 *
 * The runtime evidence, for a session anybody actually runs, is the benchmark's phase list: the
 * span named `open_gateway` must be closed before `load_conversations` opens.
 */
import { readFileSync } from 'node:fs';

// Repo-relative, like `appIcons.test.ts`: vitest runs from the frontend root.
const source = readFileSync('src/lib/composables/session/sessionAuth.ts', 'utf8');

/** The one occurrence of a phase marker, so a second copy is a failure rather than a coin toss. */
function markerIndex(phase: string): number {
  const needle = `beginStartupCatchupPhase('${phase}')`;
  const first = source.indexOf(needle);
  expect(first, `no beginStartupCatchupPhase('${phase}') in sessionAuth.ts`).toBeGreaterThan(-1);
  expect(
    source.indexOf(needle, first + 1),
    `beginStartupCatchupPhase('${phase}') appears more than once - this test can no longer say which one runs`
  ).toBe(-1);
  return first;
}

describe('the login sequence', () => {
  it('opens the gateway before restoring the conversations', () => {
    expect(markerIndex('open_gateway')).toBeLessThan(markerIndex('load_conversations'));
  });

  it('reconciles the groups AFTER the restore, because that half reads the conversations', () => {
    // `syncConnectionAfterWsOpen` publishes KeyPackages, sweeps the server's group list and
    // reconciles history - all of it against the conversations this device holds. Only the socket
    // moved up; moving this with it would have it reason about an empty map.
    expect(markerIndex('load_conversations')).toBeLessThan(markerIndex('initialize_connection'));
  });

  it('writes the push cache to the store BEFORE the restore, whose seeding issues the boot drain', () => {
    // Measured on the owner's Pixel (Play 1.8.3, 2026-12-01): with the cache consumed after the
    // drain, the drain stored the bodies of messages the push service had already shown, announced
    // them as new arrivals - a second banner each - and the previews were dropped as "already a full
    // envelope". Written first, each is a stored row the drain settles as an upgrade, announcing
    // nothing (docs/wiki/frontend/mobile.md, "A message the push showed is not announced again at
    // the boot").
    expect(markerIndex('fcm_cache')).toBeLessThan(markerIndex('load_conversations'));
    expect(source.indexOf('await consumeFcmCache(')).toBeLessThan(
      source.indexOf('await cb.loadAndRestoreConversations()')
    );
  });

  it('ends the row-seeding hold even when a sign-out stops the login before the restore', () => {
    // A stop at the landing preview or the push cache throws; the `finally` that releases the hold
    // must already be open there, or every socket frame stays held (re-review of #4340).
    const landing = source.indexOf("stopIfSignedOut('landing-preview')");
    const release = source.indexOf('mlsService.endRowSeedingHold();');
    expect(landing).toBeGreaterThan(-1);
    expect(release).toBeGreaterThan(landing);
    const between = source.slice(landing, release);
    expect(between.split('} finally {').length - 1).toBe(1);
    expect(between).not.toContain('try {');
  });

  it('takes tab leadership before it tries to open anything', () => {
    // Only the leader tab holds a socket, and BOTH halves ask `getIsTabLeader()` - which answers
    // `false` until `initTabLeadershipAsync` has resolved. Since 2026-09-16 the half that matters
    // is `startGatewayHandshake`, which runs 200 ms ahead of the adoption below: leadership moved up
    // with it, and this asserts it moved FAR enough rather than merely staying ahead of the second.
    const leadership = source.indexOf('await initTabLeadershipAsync(');
    expect(leadership).toBeGreaterThan(-1);
    expect(leadership).toBeLessThan(source.indexOf('startGatewayHandshake({'));
    expect(leadership).toBeLessThan(source.indexOf('await openGatewayConnection('));
  });

  it('opens the gateway span around the adoption, which is all that is left to wait for', () => {
    // THE SPAN NO LONGER TIMES THE HANDSHAKE, AND THE BENCHMARK MUST NOT BE READ AS THOUGH IT DID.
    // `open_gateway` now brackets the await of a socket that has been opening for 200 ms, so a
    // small number here is the handshake WINNING, not the handshake being fast.
    const span = markerIndex('open_gateway');
    expect(source.indexOf('startGatewayHandshake({')).toBeLessThan(span);
  });
});
