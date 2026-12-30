import { BadRequestException, HttpException } from '@nestjs/common';
import { ChannelsController } from './channels.controller';

/**
 * The paths this controller actually registers - not the ones its decorators look like they say.
 *
 * WRITTEN AFTER A 404 THAT SHIPPED. `@Controller('channels')` already contributes the first
 * segment, so `@Get('channels/:channelId/distribution-group')` registers
 * `/channels/channels/:channelId/...`. Nothing about that is a type error, nothing about it is a
 * lint error, and every unit test of the SERVICE passed - the service method was correct and
 * reachable by no URL. It took a private salon on production answering 404 to the one client that
 * needed it, which is precisely the shape CLAUDE.md names: a green gate is not a working system,
 * and everything verified by COMPILING proves nothing about running.
 *
 * So this file asserts the composed path, character for character, from the metadata Nest itself
 * will read at bootstrap. It is the cheapest possible substitute for a request.
 */

/** Nest's own metadata keys - imported by value rather than re-spelt, so a rename breaks here. */
const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';

/** The verbs, in `RequestMethod`'s own order. */
const VERBS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'];

/** The controller's own prefix, read from the class rather than assumed. */
const PREFIX = Reflect.getMetadata(PATH_METADATA, ChannelsController) as string;

/** Every handler on the controller as `VERB /prefix/path`, which is what a client has to hit. */
function routes(): string[] {
  const proto = ChannelsController.prototype as unknown as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor')
    .map((name) => proto[name])
    .filter((fn): fn is (...args: unknown[]) => unknown => typeof fn === 'function')
    .filter((fn) => Reflect.getMetadata(PATH_METADATA, fn) !== undefined)
    .map((fn) => {
      const path = Reflect.getMetadata(PATH_METADATA, fn) as string;
      const verb = VERBS[Reflect.getMetadata(METHOD_METADATA, fn) as number] ?? '?';
      return `${verb} /${PREFIX}${path === '/' ? '' : `/${path}`}`;
    });
}

describe('ChannelsController routing', () => {
  it('never repeats its own prefix in a handler path', () => {
    // The defect class, stated once rather than per route: the prefix is contributed by the
    // @Controller decorator, so any handler that names it again is registered one segment too deep
    // and answers 404 to the URL its author meant to write.
    const doubled = routes().filter((r) => r.includes(`/${PREFIX}/${PREFIX}/`));
    expect(doubled).toEqual([]);
  });

  it.each([
    'GET /channels/:channelId/distribution-group',
    'GET /channels/:channelId/graine/history-floor',
    'POST /channels/:channelId/distribution-group/group-info',
    'POST /channels/:channelId/join-as-admin',
    'GET /channels/workspaces/:workspaceId/distribution-group',
    'POST /channels/workspaces/:workspaceId/distribution-group/group-info',
  ])('registers %s, which the Graine client calls by that exact path', (route) => {
    // The six routes a device needs to be handed the seeds of a scope it may read, and to know
    // from which index it may hand one over. They are named literally because the client names them
    // literally - `ChannelService.distributionGroupUrl` and `graineHistoryFloor` in the frontend
    // build these strings - and no compiler relates the two sides.
    expect(routes()).toContain(route);
  });

  it('declares the salon route before the catch-all channel routes it could be shadowed by', () => {
    // Nest matches in declaration order, so `:channelId/distribution-group` has to be declared
    // before anything that could swallow it. Nothing does today; this fails the day one is added
    // above it, which is the only warning there would be.
    const all = routes();
    const salon = all.indexOf('GET /channels/:channelId/distribution-group');
    const floor = all.indexOf('GET /channels/:channelId/graine/history-floor');
    const catchAll = all.indexOf('GET /channels/:channelId/messages');
    expect(salon).toBeGreaterThanOrEqual(0);
    expect(floor).toBeGreaterThanOrEqual(0);
    expect(catchAll).toBeGreaterThan(salon);
    expect(catchAll).toBeGreaterThan(floor);
  });
});

describe('ChannelsController - what a refused send tells the client', () => {
  it('passes a typed refusal on with its code, never rebuilt from its message', async () => {
    const refusal = new BadRequestException({
      code: 'CHANNEL_SEED_FRAME_GROUP_MISMATCH',
      message: 'seedGroupId is not the key group of this channel',
    });
    const service = { sendMessage: jest.fn().mockRejectedValue(refusal) };
    const controller = new ChannelsController(service as never, {} as never, {} as never);

    const thrown = await controller.sendMessage('u1', 'ch1', {} as never).then(
      () => null,
      (e: HttpException) => e
    );

    // The client decides what to do on the code; a body carrying only the prose would make it
    // branch on a sentence, which is the distinction exactly one call site ever makes.
    expect(thrown).toBe(refusal);
    expect((refusal.getResponse() as { code?: string }).code).toBe(
      'CHANNEL_SEED_FRAME_GROUP_MISMATCH'
    );
  });
});

describe('ChannelsController.markRead - the instant read', () => {
  function build() {
    const service = { markChannelRead: jest.fn().mockResolvedValue(undefined) };
    return {
      service,
      controller: new ChannelsController(service as never, {} as never, {} as never),
    };
  }

  it('forwards a numeric body.at to the service, with the caller lower-cased', async () => {
    const { service, controller } = build();
    await controller.markRead(' U1 ', 'ch1', { at: 1_700_000_000_123 });
    expect(service.markChannelRead).toHaveBeenCalledWith('ch1', 'u1', 1_700_000_000_123);
  });

  it.each([
    ['a string', { at: '1700000000123' }],
    ['null', { at: null }],
    ['an object', { at: {} }],
    ['no body', undefined],
  ])('ignores %s: the service is told no instant', async (_label, body) => {
    const { service, controller } = build();
    await controller.markRead('u1', 'ch1', body as never);
    expect(service.markChannelRead).toHaveBeenCalledWith('ch1', 'u1', undefined);
  });
});

describe('ChannelsController - the sealed state routes (sealed-names, slice E1a)', () => {
  function build() {
    const service = { liveGraineSessions: jest.fn().mockResolvedValue(['s-msg', 'both']) };
    const sealedState = {
      liveStateSessions: jest.fn().mockResolvedValue(['s-state', 'both']),
      listForUser: jest.fn().mockResolvedValue([{ id: 'r1' }]),
      listErasedForUser: jest
        .fn()
        .mockResolvedValue([{ kind: 'roles', channelId: null, counter: 7 }]),
    };
    const sealedStateWriter = {
      // The one-snapshot read: it runs the records callback on its manager, then answers all three.
      readSnapshot: jest.fn(
        async (
          _ws: string,
          _user: string,
          list: (em: unknown) => Promise<unknown>,
          erased: (em: unknown) => Promise<unknown>
        ) => ({
          records: await list('em'),
          erasedScopes: await erased('em'),
          plainRevs: { community: 2, roles: 1, salons: { c1: 3 } },
          myPending: [{ kind: 'community', channelId: null, counter: 4, sessionId: 'p' }],
        })
      ),
      put: jest.fn().mockResolvedValue({ status: 'pending' }),
      confirm: jest.fn().mockResolvedValue({ status: 'current' }),
    };
    return {
      service,
      sealedState,
      sealedStateWriter,
      controller: new ChannelsController(
        service as never,
        sealedState as never,
        sealedStateWriter as never
      ),
    };
  }

  it('a session is live when a message names it OR a current state record does, once', async () => {
    // MUTATION: dropping the second source deletes the name of a community not renamed for a year.
    const { controller, sealedState } = build();

    const answer = await controller.liveGraineSessions(' U1 ', { sessionIds: ['a'] } as never);

    expect(answer.live.sort()).toEqual(['both', 's-msg', 's-state']);
    expect(sealedState.liveStateSessions).toHaveBeenCalledWith('u1', ['a']);
  });

  it('lists the records of a community for the caller, lower-cased', async () => {
    const { controller, sealedState, sealedStateWriter } = build();
    delete process.env.SEALED_STATE_WRITER_ENABLED;

    await expect(controller.listStateRecords(' U1 ', 'ws1')).resolves.toEqual({
      writerEnabled: false,
      records: [{ id: 'r1' }],
      erasedScopes: [{ kind: 'roles', channelId: null, counter: 7 }],
      plainRevs: { community: 2, roles: 1, salons: { c1: 3 } },
      myPending: [{ kind: 'community', channelId: null, counter: 4, sessionId: 'p' }],
    });

    // The three reads are ONE call, and the records are listed on the snapshot's manager.
    expect(sealedStateWriter.readSnapshot).toHaveBeenCalledWith(
      'ws1',
      'u1',
      expect.any(Function),
      expect.any(Function)
    );
    expect(sealedState.listForUser).toHaveBeenCalledWith('ws1', 'u1', 'em');
    expect(sealedState.listErasedForUser).toHaveBeenCalledWith('ws1', 'u1', 'em');
  });

  it('says writerEnabled only when the deploy switch is exactly true', async () => {
    const { controller } = build();
    try {
      process.env.SEALED_STATE_WRITER_ENABLED = 'true';
      expect((await controller.listStateRecords('u1', 'ws1')).writerEnabled).toBe(true);
      process.env.SEALED_STATE_WRITER_ENABLED = '1';
      expect((await controller.listStateRecords('u1', 'ws1')).writerEnabled).toBe(false);
    } finally {
      delete process.env.SEALED_STATE_WRITER_ENABLED;
    }
  });

  it('forwards the PUT and the confirm with the caller header and the body', async () => {
    const { controller, sealedStateWriter } = build();
    const put = { kind: 'community' } as never;
    await controller.putStateRecord('u1', 'ws1', put);
    expect(sealedStateWriter.put).toHaveBeenCalledWith('ws1', 'u1', put);
    const confirm = { kind: 'community', sessionId: 's' } as never;
    await controller.confirmStateRecord('u1', 'ws1', confirm);
    expect(sealedStateWriter.confirm).toHaveBeenCalledWith('ws1', 'u1', confirm);
  });
});
