import { describe, expect, it } from 'vitest';
import { RequestDeadlineError } from '$lib/utils/requestDeadline';
import { TransportFailureError } from '$lib/utils/transportFailure';
import type { MlsHostEffect } from './mlsHostProtocol';
import { createWorkerServiceEnvironment } from './workerServiceEnvironment';

function make() {
  const effects: MlsHostEffect[] = [];
  const logs: string[] = [];
  const env = createWorkerServiceEnvironment(
    (e) => effects.push(e),
    (l) => logs.push(l)
  );
  return { env, effects, logs };
}

describe('the worker service environment', () => {
  it('reports a toast as a KEY and a typed action id: no sentence, no label, no function', () => {
    const { env, effects } = make();
    const id = env.showToast({
      key: 'mls_page_ended_other_tab_writing',
      type: 'error',
      pinned: true,
      action: { id: 'reload', run: () => undefined },
    });
    expect(id).toBeNull();
    expect(effects).toEqual([
      {
        kind: 'toast',
        key: 'mls_page_ended_other_tab_writing',
        type: 'error',
        pinned: true,
        actionId: 'reload',
      },
    ]);
    expect(() => structuredClone(effects[0])).not.toThrow();
  });

  it('reports a plain notice with no action and not pinned', () => {
    const { env, effects } = make();
    env.showToast({
      key: 'mls_page_ended_other_tab_writing',
      params: { n: 2 },
      type: 'info',
    });
    expect(effects).toEqual([
      {
        kind: 'toast',
        key: 'mls_page_ended_other_tab_writing',
        params: { n: 2 },
        type: 'info',
        pinned: false,
      },
    ]);
  });

  it('keeps its own reachability fact and reports each CHANGE once, never each request', () => {
    const { env, effects } = make();
    expect(env.connectivity.isOffline).toBe(false);
    env.connectivity.notifyServerReachable();
    expect(effects).toEqual([]);
    env.connectivity.notifyServerUnreachable('transport failure: TypeError');
    env.connectivity.notifyServerUnreachable('transport failure: TypeError');
    expect(env.connectivity.isOffline).toBe(true);
    env.connectivity.notifyServerReachable();
    env.connectivity.notifyServerReachable();
    expect(env.connectivity.isOffline).toBe(false);
    expect(effects).toEqual([
      { kind: 'reachability', reachable: false, evidence: 'transport failure: TypeError' },
      { kind: 'reachability', reachable: true },
    ]);
  });

  it('a tracked request: a transport failure marks the server unreachable, an answer marks it back', () => {
    const { env, effects } = make();
    env.connectivity.trackRequest().failed(new TransportFailureError(new TypeError('boom')));
    expect(env.connectivity.isOffline).toBe(true);
    env.connectivity.trackRequest().answered();
    expect(env.connectivity.isOffline).toBe(false);
    expect(effects.map((e) => e.kind)).toEqual(['reachability', 'reachability']);
  });

  it('a deadline, an unproven answer, a suspension and a bare error say nothing about the link', () => {
    const { env, effects } = make();
    env.connectivity.trackRequest().failed(new RequestDeadlineError('read', 1000, 'GET', '/x', 0));
    env.connectivity.trackRequest().failed(new Error('aborted'));
    env.connectivity.trackRequest().unproven('GET /x answered 511');
    env.connectivity.trackRequest().suspended();
    expect(env.connectivity.isOffline).toBe(false);
    expect(effects).toEqual([]);
  });

  it('reports a group label refresh with its reason', () => {
    const { env, effects } = make();
    env.groupTreeChanged('g1', 'a commit of this device');
    expect(effects).toEqual([
      { kind: 'group-tree-changed', groupId: 'g1', why: 'a commit of this device' },
    ]);
  });

  it('reports the gateway suspension close for the tabs to probe', () => {
    const { env, effects } = make();
    env.accountSuspendedByGateway();
    expect(effects).toEqual([{ kind: 'account-suspended' }]);
  });
});
