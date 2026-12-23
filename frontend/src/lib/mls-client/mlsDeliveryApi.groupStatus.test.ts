import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { NotFromApiError, UnexpectedApiShapeError } from '$lib/utils/apiJson';
import { TransportFailureError, isTransportFailure } from '$lib/utils/transportFailure';
import { MlsDeliveryApi, NotAGroupMemberError, type MlsDeliveryFetch } from './mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * `getGroupServerStatus` must distinguish an ABSENT group (legitimate purge) from a genuine
 * network ERROR (doubt -> keep it). 'absent' PURGES, so it is read only from the delivery
 * service's JSON: the handler answers `{ found: false }` for a missing row. A bare `null` used to
 * leave Nest as an empty untyped 200, which a captive portal can answer too.
 */
function makeApi(fetchImpl: MlsDeliveryFetch): MlsDeliveryApi {
  return new MlsDeliveryApi({
    environment: testServiceEnvironment(),
    historyUrl: 'https://test.local',
    getToken: async () => 'tok',
    fetchImpl,
  });
}

/** The JSON content type the real server sends, unless a case is about a body that is not the API's. */
function response(body: string, init: { status?: number; contentType?: string | null }): Response {
  const type = init.contentType === undefined ? 'application/json' : init.contentType;
  return new Response(body, {
    status: init.status ?? 200,
    headers: type === null ? {} : { 'content-type': type },
  });
}

describe('getGroupServerStatus', () => {
  it("the server's { found: false } on 200 -> 'absent'", async () => {
    const api = makeApi(async () => response('{"found":false}', { status: 200 }));
    expect(await api.getGroupServerStatus('g1')).toBe('absent');
  });

  it("a captive portal's 200 text/html -> 'error', never a purge", async () => {
    const api = makeApi(async () =>
      response('<html>Sign in to use this network</html>', {
        status: 200,
        contentType: 'text/html',
      })
    );
    expect(await api.getGroupServerStatus('g1')).toBe('error');
  });

  it("an empty untyped 200 -> 'error': it cannot be told from a portal's, so it never purges", async () => {
    const api = makeApi(async () => response('', { status: 200, contentType: null }));
    expect(await api.getGroupServerStatus('g1')).toBe('error');
  });

  it("a JSON type whose body does not parse -> 'error'", async () => {
    const api = makeApi(async () => response('{"half', { status: 200 }));
    expect(await api.getGroupServerStatus('g1')).toBe('error');
  });

  // Only `{ found: false }` purges: any other JSON without an id is a body nobody documented.
  it.each([['null'], ['[]'], ['{}'], ['{"found":true}'], ['{"found":"false"}']])(
    "JSON %s on 200 -> 'error', never a purge",
    async (body) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const api = makeApi(async () => response(body, { status: 200 }));
      expect(await api.getGroupServerStatus('g1')).toBe('error');
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    }
  );

  // THE HANDLER NEVER ANSWERS 404 (a missing row is `{ found: false }`), so a 404 is an edge, a
  // portal or a misrouted deploy - and a route-level 404 would purge EVERY group at once.
  it.each([
    ['plain text', 'text/plain'],
    ['JSON', 'application/json'],
  ])("a 404 (%s) -> 'error', never a purge", async (_label, contentType) => {
    const api = makeApi(async () => response('Not Found', { status: 404, contentType }));
    expect(await api.getGroupServerStatus('g1')).toBe('error');
  });

  it("500 -> 'error' (doute reel, on ne purge pas)", async () => {
    const api = makeApi(async () => response('boom', { status: 500 }));
    expect(await api.getGroupServerStatus('g1')).toBe('error');
  });

  // ONLY THE 404 ACCUSES (the handler never sends one). A 5xx or a portal answers every group of a
  // sweep alike, so it stays at debug and the sweep says it once (`discoverMissingGroups`).
  it('warns on a 404 only; a 5xx and a portal 200 are debug lines', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      await makeApi(async () => response('boom', { status: 502 })).getGroupServerStatus('g1');
      await makeApi(async () =>
        response('<html>portal</html>', { status: 200, contentType: 'text/html' })
      ).getGroupServerStatus('g1');
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledTimes(2);
      await makeApi(async () =>
        response('Not Found', { status: 404, contentType: 'text/plain' })
      ).getGroupServerStatus('g1');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('never sends'));
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  it("fetch rejette (reseau coupe) -> 'error'", async () => {
    const api = makeApi(async () => {
      throw new Error('network down');
    });
    expect(await api.getGroupServerStatus('g1')).toBe('error');
  });

  it('groupe existant -> GroupMeta (avec deletedAt pour un tombstone)', async () => {
    const api = makeApi(async () =>
      response(
        JSON.stringify({
          id: 'g1',
          name: 'Equipe',
          isGroup: true,
          deletedAt: null,
        }),
        { status: 200 }
      )
    );
    const status = await api.getGroupServerStatus('g1');
    expect(status).toMatchObject({ groupId: 'g1', name: 'Equipe', isGroup: true, deletedAt: null });
  });
});

/**
 * THE ROW AS `groups.controller.ts` `getGroup` REALLY SENDS IT: the `dm_groups` entity minus
 * `createdBy`, plus `groupId` and `baseEpoch`. The status reader dropped `activeEpoch`, and the call
 * wait (`callGroupCurrent.ts`), whose own test mocks the status WITH an epoch, took every real server
 * for one that sends none (Mi 9T, 1.8.7-alpha.1). Pinned here, on the mapper itself, for both readers.
 */
describe('the group row of GET /api/mls/groups/:id - one mapping, both readers', () => {
  const controllerRow = {
    id: 'g1',
    name: 'Equipe',
    imageMediaId: null,
    isGroup: true,
    kind: 'conversation',
    distributionWorkspaceId: null,
    distributionChannelId: null,
    activeEpoch: 7,
    seatGeneration: 3,
    epochSeatGeneration: 3,
    deletedAt: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-04T09:00:00.000Z',
    groupId: 'g1',
    baseEpoch: 6,
  };
  const dated = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json', date: 'Fri, 04 Dec 2026 09:00:00 GMT' },
    });
  const expected = {
    groupId: 'g1',
    name: 'Equipe',
    isGroup: true,
    deletedAt: null,
    serverNow: Date.parse('Fri, 04 Dec 2026 09:00:00 GMT'),
    distributionWorkspaceId: null,
    distributionChannelId: null,
    kind: 'conversation',
    activeEpoch: 7,
    baseEpoch: 6,
  };

  it("getGroupServerStatus carries the server's activeEpoch, and every other field", async () => {
    const api = makeApi(async () => dated(controllerRow));
    expect(await api.getGroupServerStatus('g1')).toStrictEqual(expected);
  });

  it('getGroupMeta reads the same row to the same GroupMeta', async () => {
    const api = makeApi(async () => dated(controllerRow));
    expect(await api.getGroupMeta('g1')).toStrictEqual(expected);
  });

  it('epoch 0 is an epoch, never "the server sent none"', async () => {
    const api = makeApi(async () => dated({ ...controllerRow, activeEpoch: 0 }));
    const status = await api.getGroupServerStatus('g1');
    expect(status).toMatchObject({ activeEpoch: 0 });
  });

  it('a server predating the epochs leaves them undefined, never 0; no base published is null', async () => {
    const { activeEpoch: _a, baseEpoch: _b, ...older } = controllerRow;
    const api = makeApi(async () => dated(older));
    const status = await api.getGroupServerStatus('g1');
    expect(status).toMatchObject({ activeEpoch: undefined, baseEpoch: undefined });
    const unpublished = makeApi(async () => dated({ ...controllerRow, baseEpoch: null }));
    expect(await unpublished.getGroupServerStatus('g1')).toMatchObject({ baseEpoch: null });
  });
});

/**
 * THE 403 THIS ENDPOINT ANSWERS IS A FACT, NOT A FAULT. `GET mls/groups/:id/members` is
 * members-only by design (audit S5), so a caller asking "am I still a member" is refused precisely
 * when the answer is no. Typing that refusal is what lets `verifyCurrentUserMembership` tell it
 * apart from an outage - which it could not do while every failure was one `catch` answering `true`.
 */
describe('getGroupMembers - a status code is an answer, a transport failure is not', () => {
  // The REAL body: `assertCallerIsGroupMember` throws `refusalBody(NOT_A_MEMBER, ...)`, which Nest
  // serialises as `{ code, message }` alone - no `statusCode`. An envelope-only reading missed it,
  // and a removed member kept the conversation.
  it('raises a typed refusal on the coded 403 the route really sends, carrying the group', async () => {
    const api = makeApi(async () =>
      response('{"code":"NOT_A_MEMBER","message":"Caller is not a member of this group"}', {
        status: 403,
      })
    );

    const err = await api.getGroupMembers('g1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NotAGroupMemberError);
    expect((err as NotAGroupMemberError).groupId).toBe('g1');
  });

  it("a 403 whose code is not the contract's is no membership answer", async () => {
    const api = makeApi(async () =>
      response('{"code":"ACCESS_DENIED","message":"blocked"}', { status: 403 })
    );

    const err = await api.getGroupMembers('g1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotAGroupMemberError);
  });

  it('a JSON-speaking CDN 403 is no membership answer', async () => {
    const api = makeApi(async () =>
      response(
        '{"type":"https://developers.cloudflare.com/x","title":"Access denied","status":403,' +
          '"detail":"blocked","error_code":1020}',
        { status: 403 }
      )
    );

    const err = await api.getGroupMembers('g1').catch((e: unknown) => e);

    expect(err).not.toBeInstanceOf(NotAGroupMemberError);
  });

  // The gateway's own error pages imitate Nest's envelope for 5xx: a gateway origin, but a status
  // that says nothing about membership.
  it('an envelope-imitating 502 is no membership answer', async () => {
    const api = makeApi(async () =>
      response('{"statusCode":502,"message":"Bad Gateway"}', { status: 502 })
    );

    const err = await api.getGroupMembers('g1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotAGroupMemberError);
  });

  it("an edge's HTML 403 is no membership answer", async () => {
    const api = makeApi(async () =>
      response('<html>Access denied</html>', { status: 403, contentType: 'text/html' })
    );

    const err = await api.getGroupMembers('g1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotAGroupMemberError);
  });

  // Every other non-2xx says NOTHING about membership, so none of them may be mistaken for one.
  // A 500 read as "not a member" would retire live conversations on a bad deploy.
  it.each([401, 404, 500, 502])('leaves %i unclassified', async (status) => {
    const api = makeApi(async () => response('{}', { status }));

    const err = await api.getGroupMembers('g1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotAGroupMemberError);
  });

  it('returns the member list on 200', async () => {
    const api = makeApi(async () => response('[{"userId":"u1","deviceId":"d1"}]', { status: 200 }));

    expect(await api.getGroupMembers('g1')).toEqual([{ userId: 'u1', deviceId: 'd1' }]);
  });
});

/**
 * THE SAME REFUSAL, ON THE ENDPOINT WHERE MISREADING IT COST A LOOP. `GET mls/group-info/:id` is
 * gated on a `dm_group_members` row (`messaging.service.ts` throws `ForbiddenException` when there
 * is none), so its 403 is the server answering the exact question the recovery seam asks. Until it
 * was typed, `externalJoin` flattened it into the same `null` as "nothing published yet" - the one
 * state whose correct response is to try again - so a group we had LEFT was chased once a minute,
 * with a 403 and a broadcast asking to be re-added, terminating only if somebody deleted the group.
 *
 * The negative cases are half the point: a 503 read as "not a member" would retire live
 * conversations on a bad deploy, which is a worse failure than the one being fixed.
 */
describe('fetchGroupInfo - a refused base is a membership answer', () => {
  // `messaging.service.ts` throws `ForbiddenException(string)` here, so this one IS the envelope.
  it('raises a typed refusal on 403, carrying the group', async () => {
    const api = makeApi(async () =>
      response('{"statusCode":403,"message":"User u is not a member of group g1"}', {
        status: 403,
      })
    );

    const err = await api.fetchGroupInfo('g1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NotAGroupMemberError);
    expect((err as NotAGroupMemberError).groupId).toBe('g1');
  });

  it("an edge's HTML 403 is no membership answer", async () => {
    const api = makeApi(async () =>
      response('<html>Access denied</html>', { status: 403, contentType: 'text/html' })
    );

    const err = await api.fetchGroupInfo('g1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotAGroupMemberError);
  });

  it('a JSON-speaking edge 403 (no Nest envelope) is no membership answer either', async () => {
    const api = makeApi(async () =>
      response('{"status":403,"title":"Access denied"}', { status: 403 })
    );

    const err = await api.fetchGroupInfo('g1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotAGroupMemberError);
  });

  it.each([401, 404, 500, 502, 503])('leaves %i unclassified', async (status) => {
    const api = makeApi(async () => response('{}', { status }));

    const err = await api.fetchGroupInfo('g1').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotAGroupMemberError);
  });

  // NOT THE SAME THING AS A REFUSAL, and keeping the two apart is the whole fix: a member whose
  // group has no base published yet gets a 200 and a null body, and that caller SHOULD retry.
  it('returns null on 200 with nothing stored', async () => {
    const api = makeApi(async () => response('null', { status: 200 }));

    expect(await api.fetchGroupInfo('g1')).toBeNull();
  });

  it('returns the stored base on 200', async () => {
    const api = makeApi(async () =>
      response('{"groupInfo":"Z2k=","baseEpoch":7,"activeEpoch":7}', { status: 200 })
    );

    expect(await api.fetchGroupInfo('g1')).toEqual({
      groupInfo: 'Z2k=',
      baseEpoch: 7,
      activeEpoch: 7,
    });
  });

  // THE FACT THAT REPLACES A DOOMED ROUND TRIP (COMM-8, production 2026-08-25). A base behind the
  // group's epoch is refused by the commit gate every time, so the joiner has to be able to read
  // that here rather than learn it by building a tree and being told no.
  it('carries a base the group has outrun as two numbers', async () => {
    const api = makeApi(async () =>
      response('{"groupInfo":"Z2k=","baseEpoch":3,"activeEpoch":6}', { status: 200 })
    );

    expect(await api.fetchGroupInfo('g1')).toEqual({
      groupInfo: 'Z2k=',
      baseEpoch: 3,
      activeEpoch: 6,
    });
  });

  it('reads a missing active epoch as the base, never as zero', async () => {
    // An older delivery build does not send the field. Defaulting to 0 would mark EVERY base ahead
    // of its group and refuse every join; the base itself means "nothing known to be stale".
    const api = makeApi(async () =>
      response('{"groupInfo":"Z2k=","baseEpoch":7}', { status: 200 })
    );

    expect(await api.fetchGroupInfo('g1')).toEqual({
      groupInfo: 'Z2k=',
      baseEpoch: 7,
      activeEpoch: 7,
    });
  });

  // An empty list is a genuine answer and must not be confused with a refusal.
  it('returns an empty list on a 200 with no member', async () => {
    const api = makeApi(async () => response('[]', { status: 200 }));

    expect(await api.getGroupMembers('g1')).toEqual([]);
  });
});

/**
 * A conversation's base comes with the asking device's seat (D1 of
 * docs/wiki/protocols/mls-availability-no-holder.md): the further-device self-join reads the base and
 * whether an Add already carries this device from ONE answer.
 */
describe('fetchGroupInfo - the seat served with the base', () => {
  it('names the device and returns the seat it was served', async () => {
    const urls: string[] = [];
    const api = makeApi(async (url) => {
      urls.push(String(url));
      return response(
        JSON.stringify({
          groupInfo: 'AAA',
          baseEpoch: 4,
          activeEpoch: 4,
          seat: { status: 'pending', welcomeQueued: false, addInFlight: true },
        }),
        { status: 200 }
      );
    });

    const gi = await api.fetchGroupInfo('g1', 'dev-1');

    expect(urls[0]).toContain('/api/mls/group-info/g1?deviceId=dev-1');
    expect(gi?.seat).toEqual({ status: 'pending', welcomeQueued: false, addInFlight: true });
  });

  it('serves no seat when none, or a malformed one, came back', async () => {
    const api = makeApi(async () =>
      response(JSON.stringify({ groupInfo: 'AAA', baseEpoch: 4, seat: { status: 'x' } }), {
        status: 200,
      })
    );
    expect(await api.fetchGroupInfo('g1')).not.toHaveProperty('seat');
  });
});

// `null` MEANS "THE SERVER SAYS THERE IS NO SUCH GROUP", and nothing else. A failed read used to
// answer `null` too, so a dropped connection read as "group not found" (a welcome request was
// refused for it). Every failure now throws, typed.
describe('getGroupMeta: null is an answer, a failure throws', () => {
  it("the server's { found: false } on 200 -> null", async () => {
    const api = makeApi(async () => response('{"found":false}', { status: 200 }));
    expect(await api.getGroupMeta('g1')).toBeNull();
  });

  // The handler never sends a 404 (a missing row is `{ found: false }`), so a 404 is an edge, a
  // portal or a misrouted deploy: doubt, never "the group does not exist".
  it('a 404 throws an ApiRefusalError, it is not "not found"', async () => {
    const api = makeApi(async () => response('Not Found', { status: 404 }));
    const error = await api.getGroupMeta('g1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiRefusalError);
    expect((error as ApiRefusalError).status).toBe(404);
  });

  it('a 500 throws an ApiRefusalError carrying the status', async () => {
    const api = makeApi(async () => response('boom', { status: 500 }));
    const error = await api.getGroupMeta('g1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiRefusalError);
    expect((error as ApiRefusalError).status).toBe(500);
  });

  it('a network failure rejects with the typed transport failure the fetch layer raised', async () => {
    const raised = new TransportFailureError(new TypeError('Failed to fetch'));
    const api = makeApi(async () => {
      throw raised;
    });
    const error = await api.getGroupMeta('g1').catch((e: unknown) => e);
    expect(error).toBe(raised);
    expect(isTransportFailure(error)).toBe(true);
  });

  it("a portal's 200 text/html throws a NotFromApiError", async () => {
    const api = makeApi(async () =>
      response('<html>Sign in</html>', { status: 200, contentType: 'text/html' })
    );
    await expect(api.getGroupMeta('g1')).rejects.toBeInstanceOf(NotFromApiError);
  });

  it('an unparseable JSON body throws a NotFromApiError', async () => {
    await expect(
      makeApi(async () => response('{"half', { status: 200 })).getGroupMeta('g1')
    ).rejects.toBeInstanceOf(NotFromApiError);
  });

  it('API JSON that is no group throws an UnexpectedApiShapeError, not a NotFromApiError', async () => {
    const error = await makeApi(async () => response('{}', { status: 200 }))
      .getGroupMeta('g1')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnexpectedApiShapeError);
    expect(error).not.toBeInstanceOf(NotFromApiError);
    expect(isTransportFailure(error)).toBe(true);
  });
});
