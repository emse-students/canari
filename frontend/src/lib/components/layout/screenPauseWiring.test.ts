import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The one wiring fact `screenLifecycle.test.ts` cannot reach: that `ChatBackgroundService` hands the
 * SCREEN edges to the sequence, and reads the screen fact wherever it used to read the visibility API.
 *
 * WHAT BROKE (1.8.4-alpha.1 reading, Mi 9T, 2026-11-29): three `onPause` spells with the WebView still
 * `visible` - the pause was keyed on `visibilitychange`, never ran, and the socket died off screen
 * (`4 pings without server response`). The behaviour of the sequence is driven in
 * `screenLifecycle.test.ts`; the edge itself in `appForeground.test.ts`.
 *
 * A SOURCE GUARD, like `reconnectListingWiring.test.ts`: the wiring sits in an `onMount` of a
 * component whose harness would fake the session, the native bridge and the DOM.
 */
// From `process.cwd()`, for the reason `sessionExpiredRelease.test.ts` gives.
const source = readFileSync(
  join(process.cwd(), 'src/lib/components/layout/ChatBackgroundService.svelte'),
  'utf8'
);

describe('ChatBackgroundService - every lifecycle decision reads the screen, not the visibility API', () => {
  it('hands the screen edges to the leave/return sequence and releases the subscription', () => {
    expect(source).toContain('const lifecycle = createScreenLifecycle({');
    expect(source).toContain('screenLifecycle = lifecycle;');
    expect(source).toMatch(/const stopScreenChange = onAppScreenChange\(handleScreenChange\);/);
    expect(source).toMatch(/\n\s+stopScreenChange\(\);/);
  });

  // REVIEW OF #4249: a DM read mark or any send encrypted AFTER the checkpoint's export spends the
  // generation the native drain spends from that export (`SecretReuseError` at the peer). The order,
  // and the release in a `finally`, are `runLeave`'s and driven in `screenLifecycle.test.ts`; here,
  // that the leave hands it the real steps.
  it('the leave is runLeave over the deliveries, the hand-off, the checkpoint and the release', () => {
    const start = source.indexOf('leave: (isLatestEdge) =>');
    const leave = source.slice(start, source.indexOf('onReturnOwed:', start));
    expect(leave).toContain('runLeave(');
    expect(leave).toContain('deliverLeaving: runLeavingFlushes,');
    expect(leave).toContain('if (isMobileTauriRuntime()) await getOutbox()?.handOff();');
    expect(leave).toContain('ownsMlsState: () => mlsGestureHost().runsHere(),');
    expect(leave).toContain('checkpoint: flushActiveMlsStateEncrypted,');
    expect(leave).toContain('closeExport: () => globalSession.ensureMls().closeHandOffExport(),');
    expect(leave).toContain("release: () => invokeNativeAwaited('pause_mls_foreground'),");
    expect(leave).toContain('stopHeartbeat: stopForegroundHeartbeat,');
    expect(leave).toContain('isLatestEdge');
  });

  it('the return takes the outbox back only after the reload and the reconcile', () => {
    const takeBack = source.lastIndexOf('getOutbox()?.takeBack();');
    expect(source.indexOf("name: 'reload'")).toBeLessThan(takeBack);
    expect(source.indexOf('await adoptNativeOutboxEntries()')).toBeLessThan(takeBack);
  });

  // REVIEW OF #4249, P2-A: stopped at the edge, the heartbeat let the guard lapse on its own 30 s
  // clock while the leave still awaited a POST, and the native drain sent from a state the warm lane
  // was still advancing. It stops once the leave has settled - its release is the last thing in it.
  it('the foreground heartbeat survives the leave and stops only after the NEWEST leave released', () => {
    expect(source).not.toMatch(
      /createPausableInterval\(\s*\(\) => invokeNative\('mls_foreground_heartbeat'\)/
    );
    const handler = source.slice(
      source.indexOf('const handleScreenChange = (onScreen: boolean) => {'),
      source.indexOf('const handleOnlineResume')
    );
    expect(handler).toContain('startForegroundHeartbeat();');
    // By the leave (`runLeave`, after its release), signed out at the edge, and at teardown - never
    // keyed on a chain tail an earlier leave owns.
    expect(handler).not.toMatch(/leaving\.then/);
    expect(source.match(/stopForegroundHeartbeat\(\);/g)).toHaveLength(2);
    expect(source.match(/stopHeartbeat: stopForegroundHeartbeat,/g)).toHaveLength(1);
  });

  it('a reload that failed and may pass fails the step (owed); only a lost session stops it', () => {
    const start = source.indexOf("name: 'reload',");
    const step = source.slice(start, source.indexOf("name: 'key-group-joins'", start));
    expect(step).toContain('if (!(e instanceof MlsSessionVacantError)) throw e;');
    expect(step).toContain("return 'stop' as const;");
  });

  // REVIEW OF #4254: the release's promise was dropped with an empty catch.
  it('a native guard command that fails is said, and is not sent off Tauri', () => {
    const start = source.indexOf('const invokeNative = (cmd: string): void => {');
    const body = source.slice(start, source.indexOf('\n    };', start));
    expect(body).toContain('if (!isTauriRuntime()) return;');
    expect(body).toContain('console.error(`[MLS] native ${cmd} failed:`, e);');
    expect(body).not.toContain('.catch(() => {})');
  });

  it('a return owed after a failed step runs again on a touch and on the network back', () => {
    expect(source).toContain("lifecycle.retryOwedReturn('a touch')");
    expect(source).toContain("lifecycle.retryOwedReturn('the network back')");
  });

  // REVIEW OF #4249: a sign-out or a lost MLS session with no screen edge left the notice set, and the
  // next login said "reconnecting" over a working connection.
  it('a session that ends forgets its owed return and the notice, as does the teardown', () => {
    /** A component-level function's body: from its signature to its closing brace. */
    const body = (from: string) =>
      source.slice(source.indexOf(from), source.indexOf('\n  }\n', source.indexOf(from)));
    expect(body('function handleSignedOut(): void {')).toContain('forgetOwedReturn();');
    expect(body('async function handleMlsSessionLost(why: MlsSessionLoss) {')).toContain(
      'forgetOwedReturn();'
    );
    const forget = body('function forgetOwedReturn(): void {');
    expect(forget).toContain('screenLifecycle?.sessionEnded();');
    expect(forget).toContain('resumeOwed.set(false);');
    const teardown = source.slice(source.lastIndexOf('stopForegroundHeartbeat();'));
    expect(teardown.slice(0, 300)).toContain('forgetOwedReturn();');
  });

  it('reads document visibility nowhere', () => {
    expect(source).not.toMatch(/document\.visibilityState|document\.hidden/);
    expect(source).not.toMatch(/addEventListener\('visibilitychange'/);
  });
});
