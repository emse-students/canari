// @vitest-environment happy-dom
import { DeliveryUnreachableError, GroupExitRefusedError, MlsDeliveryApi } from './mlsDeliveryApi';
import {
  ackMessagesWithRetry,
  clearPersistedPendingAcks,
  readPersistedPendingAcks,
} from './ackRetry';
import { isDefinitiveCommitRefusal } from './commitSubmission';
import { NotFromApiError } from '$lib/utils/apiJson';
import { classifyExitFailure } from '$lib/utils/chat/pendingGroupExits';
import { isTransportFailure } from '$lib/utils/transportFailure';

/**
 * A 2xx THAT IS NOT THE DELIVERY SERVICE'S JSON IS NO ANSWER. Under a captive portal every request is
 * answered `200 text/html` without reaching the server, and the send read that as "accepted, answer
 * unreadable": the outbox dropped a message nobody received (cross-client rig, `1.4.1-alpha.3`).
 * Each case is one response a member's device can meet on `/api/mls/*`.
 */
const portal = () =>
  new Response('<html><body>Sign in to use this network</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

const makeApi = (...answers: Array<() => Response>) => {
  const fetchImpl = vi.fn(async () => answers.shift()!());
  const api = new MlsDeliveryApi({
    historyUrl: 'https://example.test',
    getToken: async () => 'token',
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  api.userId = 'u1';
  api.deviceId = 'd1';
  return { api, fetchImpl };
};

describe('postApplicationMessage reads WHO answered before it reads an acceptance', () => {
  it('a portal 200 (text/html) is a transport failure, never an accepted frame', async () => {
    const { api } = makeApi(portal);
    const failure = await api.postApplicationMessage('g1', 'AAAA').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(DeliveryUnreachableError);
    expect(isTransportFailure(failure)).toBe(true);
    expect((failure as DeliveryUnreachableError).cause).toBeInstanceOf(NotFromApiError);
  });

  it('an empty 2xx is no answer either, whatever its content type says', async () => {
    const { api } = makeApi(
      () => new Response(null, { status: 200 }),
      () => new Response('', { status: 200, headers: { 'content-type': 'application/json' } })
    );
    for (let i = 0; i < 2; i++) {
      const failure = await api.postApplicationMessage('g1', 'AAAA').catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(DeliveryUnreachableError);
      expect((failure as DeliveryUnreachableError).cause).toBeInstanceOf(NotFromApiError);
    }
  });

  it("the service's JSON without `receivedAt` (a server predating it) is accepted and undated", async () => {
    const { api } = makeApi(() => Response.json({ status: 'sent', queued: 1, sent: 1 }));
    await expect(api.postApplicationMessage('g1', 'AAAA')).resolves.toBeNull();
  });

  it("the service's JSON of another shape is accepted and undated - the gateway answered", async () => {
    const { api } = makeApi(
      () => Response.json([1, 2]),
      () => Response.json({ receivedAt: 'yesterday' })
    );
    await expect(api.postApplicationMessage('g1', 'AAAA')).resolves.toBeNull();
    await expect(api.postApplicationMessage('g1', 'AAAA')).resolves.toBeNull();
  });

  it('the receive time the service answered is returned', async () => {
    const { api } = makeApi(() => Response.json({ receivedAt: 1_700_000_000_123 }));
    await expect(api.postApplicationMessage('g1', 'AAAA')).resolves.toBe(1_700_000_000_123);
  });
});

describe('the commit gate, the published base and the pull read a portal the same way', () => {
  it('a portal 200 on POST /commit is no verdict: a transport failure, never a refusal', async () => {
    const { api } = makeApi(portal);
    const failure = await api.submitCommit('g1', 3, 'AAAA').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NotFromApiError);
    expect(isTransportFailure(failure)).toBe(true);
    // The caller keeps the stage and resubmits on exactly this reading.
    expect(isDefinitiveCommitRefusal(failure)).toBe(false);
  });

  it("the gate's own JSON is still its verdict", async () => {
    const { api } = makeApi(() => Response.json({ accepted: true, newEpoch: 4 }));
    await expect(api.submitCommit('g1', 3, 'AAAA')).resolves.toEqual({
      accepted: true,
      newEpoch: 4,
    });
  });

  it('a portal 200 on POST /group-info is no answer, never `stored: false`', async () => {
    const { api } = makeApi(portal);
    const failure = await api.storeGroupInfo('g1', 'AAAA', 3).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NotFromApiError);
  });

  it("reads the server's refusal of a base ahead of the group from its typed field", async () => {
    const { api } = makeApi(() => Response.json({ stored: false, refused: 'base_ahead_of_group' }));
    await expect(api.storeGroupInfo('g1', 'AAAA', 3)).resolves.toEqual({
      stored: false,
      refused: 'base-ahead-of-group',
    });
    // Any other word is no cause: a plain `stored: false`, the monotonic rule's answer.
    const other = makeApi(() => Response.json({ stored: false, refused: 'something-else' })).api;
    await expect(other.storeGroupInfo('g1', 'AAAA', 3)).resolves.toEqual({ stored: false });
  });

  it('a portal 200 on GET /group-info is no answer, never "no base"', async () => {
    const { api } = makeApi(portal, () => Response.json({ groupInfo: null }));
    const failure = await api.fetchGroupInfo('g1').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NotFromApiError);
    // The server's own "nothing stored" is still read as no base.
    await expect(api.fetchGroupInfo('g1')).resolves.toBeNull();
  });

  it('a JSON-typed pull page that does not parse fails at once too, as the same type', async () => {
    const { api, fetchImpl } = makeApi(
      () => new Response('{"half', { status: 200, headers: { 'content-type': 'application/json' } })
    );
    const failure = await api.pullPendingMessagesJson().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NotFromApiError);
    expect((failure as NotFromApiError).cause).toBeInstanceOf(SyntaxError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a portal 200 on the pending pull fails at once - one request, no halving against it', async () => {
    const { api, fetchImpl } = makeApi(portal);
    const failure = await api.pullPendingMessagesJson().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NotFromApiError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("a delete for everyone is done only on the delivery service's answer", () => {
  it('a 404 is refused, never "already gone" - the route never sends one', async () => {
    const { api } = makeApi(() => new Response('Not Found', { status: 404 }));
    await expect(api.deleteGroupOnServer('g1')).rejects.toBeInstanceOf(GroupExitRefusedError);
  });

  it('a portal 200 is no answer', async () => {
    const { api } = makeApi(portal);
    await expect(api.deleteGroupOnServer('g1')).rejects.toBeInstanceOf(NotFromApiError);
  });

  // A replayed delete-for-everyone by a member removed meanwhile is answered the coded
  // `NOT_A_MEMBER` (no `statusCode`): the service's answer, so the owed delete is forgotten.
  it("the service's coded 403 is its answer; an unknown code is not", async () => {
    const { api } = makeApi(
      () =>
        Response.json(
          { code: 'NOT_A_MEMBER', message: 'Caller is not a member of this group' },
          { status: 403 }
        ),
      () => Response.json({ code: 'NOT_A_MEMBER_X', message: 'm' }, { status: 403 })
    );
    const coded = await api.deleteGroupOnServer('g1').catch((e: unknown) => e);
    expect((coded as GroupExitRefusedError).origin).toBe('gateway');
    expect((coded as GroupExitRefusedError).code).toBe('NOT_A_MEMBER');
    expect(classifyExitFailure(coded)).toBe('already-gone');
    const unknown = await api.deleteGroupOnServer('g1').catch((e: unknown) => e);
    expect((unknown as GroupExitRefusedError).origin).toBe('edge');
    // A code is never read off a body that is not the service's.
    expect((unknown as GroupExitRefusedError).code).toBeNull();
    expect(classifyExitFailure(unknown)).toBe('refused');
  });

  it("the service's JSON 200 is done", async () => {
    const { api } = makeApi(() => Response.json({ status: 'deleted' }));
    await expect(api.deleteGroupOnServer('g1')).resolves.toBeUndefined();
  });
});

describe("a leave and a dismiss are done only on the delivery service's answer", () => {
  it('a portal 200 on the leave is no answer, so the owed leave is kept', async () => {
    const { api } = makeApi(portal);
    const failure = await api.removeMemberFromServer('g1', 'u1').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NotFromApiError);
    expect(isTransportFailure(failure)).toBe(true);
  });

  it("the leave carries WHO refused it: an edge's 403 page is not the service's", async () => {
    const { api } = makeApi(
      () =>
        new Response('<html>Forbidden</html>', {
          status: 403,
          headers: { 'content-type': 'text/html' },
        }),
      // The REAL refusal of a removed member's leave: `assertCallerMayMutateMembership` throws
      // `refusalBody(MEMBERSHIP_NOT_ALLOWED, ...)`, serialised WITHOUT Nest's `statusCode`.
      () =>
        Response.json(
          {
            code: 'MEMBERSHIP_NOT_ALLOWED',
            message: 'Caller is not authorized to modify this group membership',
          },
          { status: 403 }
        )
    );
    const edge = await api.removeMemberFromServer('g1', 'u1').catch((e: unknown) => e);
    expect(edge).toBeInstanceOf(GroupExitRefusedError);
    expect((edge as GroupExitRefusedError).origin).toBe('edge');
    expect(classifyExitFailure(edge)).toBe('refused');
    const gateway = await api.removeMemberFromServer('g1', 'u1').catch((e: unknown) => e);
    expect((gateway as GroupExitRefusedError).origin).toBe('gateway');
    // End to end: the owed leave is forgotten on the service's own coded 403, not replayed forever.
    expect(classifyExitFailure(gateway)).toBe('already-gone');
  });

  it("a JSON 403 that is neither Nest's envelope nor a contract code keeps the owed leave", async () => {
    const { api } = makeApi(
      () => Response.json({ code: 'ACCESS_DENIED', message: 'blocked' }, { status: 403 }),
      () =>
        Response.json(
          { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'x', error_code: 1020 },
          { status: 403 }
        )
    );
    for (let i = 0; i < 2; i++) {
      const failure = await api.removeMemberFromServer('g1', 'u1').catch((e: unknown) => e);
      expect((failure as GroupExitRefusedError).origin).toBe('edge');
      expect(classifyExitFailure(failure)).toBe('refused');
    }
  });

  it("a pending member's 409 awaiting_admission is labelled the service's, and still kept", async () => {
    const { api } = makeApi(() =>
      Response.json(
        { error: 'awaiting_admission', message: 'a member has not admitted this person yet' },
        { status: 409 }
      )
    );
    const failure = await api.removeMemberFromServer('g1', 'u1').catch((e: unknown) => e);
    expect((failure as GroupExitRefusedError).origin).toBe('gateway');
    expect((failure as GroupExitRefusedError).message).toContain('409 (gateway)');
    expect(classifyExitFailure(failure)).toBe('refused');
  });

  it('an envelope-imitating 503 keeps the owed leave: the status says nothing about the exit', async () => {
    const { api } = makeApi(() =>
      Response.json({ statusCode: 503, message: 'Service Unavailable' }, { status: 503 })
    );
    const failure = await api.removeMemberFromServer('g1', 'u1').catch((e: unknown) => e);
    expect(classifyExitFailure(failure)).toBe('refused');
  });

  it("the service's JSON 200 is a leave done", async () => {
    const { api } = makeApi(() => Response.json({ status: 'removed' }));
    await expect(api.removeMemberFromServer('g1', 'u1')).resolves.toBeUndefined();
  });

  it('a portal 200 on the dismiss recorded nothing', async () => {
    const { api } = makeApi(portal);
    await expect(api.dismissGroup('g1')).rejects.toBeInstanceOf(NotFromApiError);
  });

  it("the service's JSON 200 is a dismiss recorded", async () => {
    const { api } = makeApi(() => Response.json({ status: 'dismissed' }));
    await expect(api.dismissGroup('g1')).resolves.toBeUndefined();
  });
});

describe("a rename, a group image and a member registration are done only on the service's answer", () => {
  it('a portal 200 renamed nothing: no answer, so the caller never broadcasts the new name', async () => {
    const { api } = makeApi(portal);
    const failure = await api.renameGroup('g1', 'New name').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NotFromApiError);
    expect(isTransportFailure(failure)).toBe(true);
  });

  it('a portal 200 set no image', async () => {
    const { api } = makeApi(portal);
    await expect(api.setGroupImage('g1', 'm1')).rejects.toBeInstanceOf(NotFromApiError);
  });

  it("the service's JSON 200 is done, for both", async () => {
    const { api } = makeApi(
      () => Response.json({ status: 'renamed' }),
      () => Response.json({ status: 'updated', imageMediaId: null })
    );
    await expect(api.renameGroup('g1', 'New name')).resolves.toBeUndefined();
    await expect(api.setGroupImage('g1', null)).resolves.toBeUndefined();
  });

  it('a portal 200 on registerMember is logged as no answer, never read as an enrolment', async () => {
    // No answer is narrated at WARN by its class, never filed beside a defect at ERROR (2026-11-25).
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { api } = makeApi(portal, () => Response.json({ status: 'added' }));
    await expect(api.registerMember('g1', 'u2')).resolves.toBeUndefined();
    expect(warns.mock.calls.some((c) => String(c[0]).includes('NotFromApiError'))).toBe(true);
    warns.mockClear();
    await expect(api.registerMember('g1', 'u2')).resolves.toBeUndefined();
    expect(warns).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
    warns.mockRestore();
  });
});

describe('an ACK a portal answered acknowledged nothing', () => {
  const body = { userId: 'user-a', deviceId: 'device-a', messageIds: ['row-1'] };

  beforeEach(() => {
    clearPersistedPendingAcks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearPersistedPendingAcks();
  });

  it('keeps the ids, and the attempt after the portal acknowledges them', async () => {
    const answers: Array<() => Response> = [
      portal,
      portal,
      portal,
      portal,
      () => Response.json({ status: 'deleted', count: 1 }),
    ];
    const fetchFn = vi.fn(async () => answers.shift()!());
    vi.stubGlobal('fetch', fetchFn);
    const logs: string[] = [];

    const first = ackMessagesWithRetry('https://example.test', {}, body, (l) => logs.push(l));
    await vi.advanceTimersByTimeAsync(10_000);
    await first;

    // Four attempts, each read as a failure, then the ids are kept for the next connect.
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(logs.some((l) => l.includes('NotFromApiError'))).toBe(true);
    expect(readPersistedPendingAcks()?.messageIds).toEqual(['row-1']);

    // The portal ends: the next ack carries the kept ids and clears them only on the API's answer.
    await ackMessagesWithRetry('https://example.test', {}, { ...body, messageIds: [] });
    expect(fetchFn).toHaveBeenCalledTimes(5);
    expect(
      JSON.parse((fetchFn.mock.calls[4] as unknown as [string, RequestInit])[1].body as string)
    ).toEqual({
      ...body,
      messageIds: ['row-1'],
    });
    expect(readPersistedPendingAcks()).toBeNull();
  });
});
