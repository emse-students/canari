import { describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import {
  awaitExternalCommitVerdict,
  externalCommitAwaitsVerdict,
  openExternalCommitWindow,
} from '$lib/utils/chat/externalCommitVerdict';
import { MLS_HOST_MEMBERS, createInPageMlsHost, type MlsHostMemberKind } from './mlsHostInPage';
import { mlsHostServiceOf } from './mlsHostIdentity';

vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));

const members = Object.entries(MLS_HOST_MEMBERS) as [string, MlsHostMemberKind][];
const methods = members.filter(([, kind]) => kind !== 'handler').map(([name]) => name);

/**
 * A service whose every method records its call and answers a value of its own, so a forward that
 * dropped an argument, swapped `this` or rebuilt the answer is seen. Generated from the member table,
 * which the compiler holds equal to `IMlsService`.
 */
function recordingService(omit: string[] = []) {
  const calls: { name: string; self: unknown; args: unknown[] }[] = [];
  const answers = new Map<string, object>();
  const service: Record<string, unknown> = {};
  for (const name of methods) {
    if (omit.includes(name)) continue;
    const answer = { from: name };
    answers.set(name, answer);
    service[name] = function (this: unknown, ...args: unknown[]) {
      calls.push({ name, self: this, args });
      return answer;
    };
  }
  return { service, calls, answers };
}

describe('the in-page MLS host', () => {
  it('lists the members of IMlsService, each once', () => {
    // The kinds are checked by the compiler (`MlsHostMemberKinds`); here, that the table is not empty
    // and has both kinds a port must tell apart.
    expect(methods.length).toBeGreaterThan(100);
    expect(members.some(([, kind]) => kind === 'sync')).toBe(true);
    expect(members.some(([, kind]) => kind === 'async')).toBe(true);
  });

  it.each(methods)('forwards %s with its arguments, its this and its answer', (name) => {
    const { service, calls, answers } = recordingService();
    const host = createInPageMlsHost(service as unknown as IMlsService) as unknown as Record<
      string,
      (...a: unknown[]) => unknown
    >;
    const args = [{ a: 1 }, 'two', undefined];
    const answer = host[name](...args);
    expect(answer).toBe(answers.get(name));
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe(name);
    expect(calls[0].self).toBe(service);
    expect(calls[0].args).toEqual(args);
    expect(calls[0].args).toHaveLength(3);
    expect(calls[0].args[0]).toBe(args[0]);
  });

  it('passes the same number of arguments, none added', () => {
    const { service, calls } = recordingService();
    const host = createInPageMlsHost(service as unknown as IMlsService);
    host.getLocalGroups();
    expect(calls[0].args).toHaveLength(0);
  });

  it('throws what the service throws, in the same turn', () => {
    const { service } = recordingService();
    const failure = new Error('refused');
    service.getEpoch = () => {
      throw failure;
    };
    const host = createInPageMlsHost(service as unknown as IMlsService);
    expect(() => host.getEpoch('g')).toThrow(failure);
  });

  it('looks the method up at each call, so a spy installed later is honoured', () => {
    const { service } = recordingService();
    const host = createInPageMlsHost(service as unknown as IMlsService);
    const later = vi.fn(() => 7);
    service.getEpoch = later;
    expect(host.getEpoch('g')).toBe(7);
    expect(later).toHaveBeenCalledWith('g');
  });

  it('leaves an optional method the service lacks absent, so `?.` and `in` answer the same', () => {
    const { service } = recordingService(['processIncomingMessagesBatch', 'fetchHistoryBatch']);
    const host = createInPageMlsHost(service as unknown as IMlsService);
    expect('processIncomingMessagesBatch' in host).toBe(false);
    expect(host.processIncomingMessagesBatch).toBeUndefined();
    expect('fetchHistoryBatch' in host).toBe(false);
    expect('onWelcomeProcessed' in host).toBe(true);
  });

  it('reads and assigns the onChannelEvent handler on the service itself', () => {
    const { service } = recordingService();
    const host = createInPageMlsHost(service as unknown as IMlsService);
    const handler = vi.fn();
    host.onChannelEvent = handler;
    expect(service.onChannelEvent).toBe(handler);
    const other = vi.fn();
    service.onChannelEvent = other;
    expect(host.onChannelEvent).toBe(other);
  });

  it('resolves to the service it wraps, and anything else to itself', () => {
    const { service } = recordingService();
    const host = createInPageMlsHost(service as unknown as IMlsService);
    expect(mlsHostServiceOf(host)).toBe(service);
    expect(mlsHostServiceOf(service)).toBe(service);
  });

  it('answers the external-commit window the service opened as `this` to a caller holding the host', async () => {
    // `externalJoin` opens the window on the service instance; the inbound pipeline asks with the
    // host the session holds. Without the resolution the host would read "no window" and install a
    // Welcome on a group held by an unanswered commit.
    const { service } = recordingService();
    const host = createInPageMlsHost(service as unknown as IMlsService);
    const close = openExternalCommitWindow(service, 'g');
    expect(externalCommitAwaitsVerdict(host, 'g')).toBe(true);
    let settled = false;
    const waited = awaitExternalCommitVerdict(host, 'g').then((w) => {
      settled = true;
      return w;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    close();
    expect(await waited).toBe(true);
    expect(externalCommitAwaitsVerdict(host, 'g')).toBe(false);
  });
});
