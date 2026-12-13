import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Guard on what a tab does the moment leadership changes hands.
 *
 * The behaviour is not executable in a unit test - the handlers are registered inside
 * `useChatSession`, a Svelte 5 rune composable wired to the WebSocket, MLS and storage - but the
 * decision they encode is small and load-bearing: a tab that takes over must NOT keep sending from
 * the MLS state it loaded, because the leader it replaces has been advancing that ratchet on disk
 * ever since (WP-MULTITAB-1). The same technique as `session/offlineUnlock.test.ts`.
 */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const useChatSession = read('./useChatSession.svelte.ts');
const outbox = read('../utils/chat/outbox.ts');

/** The body of a `setTabLeader*Handler((…) => { … })` registration. */
function handlerBody(name: string): string {
  const start = useChatSession.search(new RegExp(`${name}\\(\\(\\w*\\) => \\{`));
  expect(start).toBeGreaterThan(-1);
  const rest = useChatSession.slice(start);
  return rest.slice(0, rest.indexOf('\n  });') + 6);
}

describe('a change of tab leadership never leaves a stale ratchet sending', () => {
  it('reloads on promotion instead of only reconnecting the WebSocket', () => {
    // Reconnecting alone would resume sending from the snapshot this tab loaded, at a generation
    // the peer has already consumed - the message reaches the server and is dropped on arrival.
    // The reload is one function, shared with a login promoted before it went live (`sessionAuth`).
    const promoted = handlerBody('setTabLeaderPromotedHandler');
    expect(promoted).toContain('reloadForPromotion(cb.log)');
    const start = useChatSession.indexOf('function reloadForPromotion(');
    expect(start).toBeGreaterThan(-1);
    const reload = useChatSession.slice(start, useChatSession.indexOf('\n  }\n', start));
    expect(reload).toContain('markPromotionReload()');
    expect(reload).toContain('window.location.reload()');
  });

  it('still reloads on demotion, so a released leader restarts read-only', () => {
    expect(handlerBody('setTabLeaderDemotedHandler')).toContain('window.location.reload()');
  });

  it('does not reload a tab that gave the lead up because its own session cannot serve (2026-11-24)', () => {
    // The keypad or a recovery screen is on that page: a reload would throw the member out of it,
    // and there is no live session to tear down. The early return precedes the reload.
    const body = handlerBody('setTabLeaderDemotedHandler');
    const early = body.indexOf("if (cause === 'session-cannot-serve') return;");
    expect(early).toBeGreaterThan(-1);
    expect(early).toBeLessThan(body.indexOf('window.location.reload()'));
  });

  it('carries the conversation open AT the reload, not when the lead went (review of #4224)', () => {
    // A demotion waits out the drain before reloading: the reader may pick another conversation
    // meanwhile, and that newer pick is the one the next load must restore.
    const body = handlerBody('setTabLeaderDemotedHandler');
    const reload = body.slice(body.indexOf('const reload = () =>'));
    expect(reload.indexOf('rememberSelectionForReload(cb.log)')).toBeGreaterThan(-1);
    expect(reload.indexOf('rememberSelectionForReload(cb.log)')).toBeLessThan(
      reload.indexOf('window.location.reload()')
    );
    expect(body.indexOf('rememberSelectionForReload')).toBeGreaterThan(
      body.indexOf('const reload = () =>')
    );
  });

  it('reloads on demotion only behind the ingest windows open then (review of #3321)', () => {
    // A reload while a drain still buffers its rows loses a message a landed checkpoint already
    // spent; the wait itself is pinned in `BaseMlsService.leadLostAck.test.ts`.
    const body = handlerBody('setTabLeaderDemotedHandler');
    expect(body).toContain('.whenBulkIngestsClosed()');
    expect(body).toContain('reloadGate(userId, settled)');
    expect(body).toContain('.then(reload)');
  });

  it('reloads on demotion through the gate that also waits for its own key change (P3)', () => {
    // The behaviour of the gate is pinned in `deviceKeyGate.crossRealm.test.ts` (`reloadGate`).
    const body = handlerBody('setTabLeaderDemotedHandler');
    expect(body).toContain('reloadGate(userId, settled)');
    expect(body).toContain('.then(reload)');
  });

  it('marks a PIN change from its first step, before the server is asked (P3)', () => {
    const auth = read('./session/sessionAuth.ts');
    const start = auth.indexOf('export async function changePinImpl(');
    expect(start).toBeGreaterThan(-1);
    const body = auth.slice(start, auth.indexOf('\n}\n', start));
    expect(body).toContain('withRealmKeyChange(userId');
    expect(body).not.toContain("route: 'pin-change'");
  });
});

describe('only the leader tab encrypts', () => {
  it('gates the outbox flush on the state authority before it can reach mlsService.sendMessage', () => {
    const start = outbox.indexOf('async function runFlush');
    expect(start).toBeGreaterThan(-1);
    const body = outbox.slice(start);
    // The gesture host (`refusesCommitsHere` behind it - only with the in-page host), not the election: a leader promoted in
    // place, its reload owed, flushes nothing either (review of #3371).
    const gateAt = body.indexOf('if (!mlsGestureHost().runsHere())');
    expect(gateAt).toBeGreaterThan(-1);
    // The gate has to precede every reason a flush could be attempted, offline checks included.
    expect(gateAt).toBeLessThan(body.indexOf('connectivity.isOffline'));
    expect(body.slice(gateAt)).toContain('requestLeaderOutboxFlush()');
  });
});
