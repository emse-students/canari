import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { ChannelService } from './channel.service';
import { CHANNEL_PERMISSIONS } from './permissions';

/**
 * A community cover image is only ever one the ACTOR uploaded (or the one already shown): the claim
 * runs first, then the ownership question, then the write, all in one transaction.
 */
const WS = '11111111-1111-4111-8111-111111111111';
const IMG = '22222222-2222-4222-8222-222222222222';

function build(current: string | null) {
  const events: string[] = [];
  const workspaceRow = { id: WS, imageMediaId: current };
  const tx = {
    // The FOR UPDATE re-read of the workspace row inside the transaction.
    getRepository: () => ({
      findOne: jest.fn(async (opts: { lock?: { mode: string } }) => {
        events.push(opts.lock?.mode === 'pessimistic_write' ? 'reread-for-update' : 'reread');
        return workspaceRow;
      }),
    }),
    query: jest.fn(async (sql: string) => {
      if (sql.includes('pg_advisory_xact_lock')) events.push('lock');
      if (sql.startsWith('DELETE FROM media_delete_outbox')) events.push('unqueue');
      return [];
    }),
  };
  const workspaceRepo = {
    findOne: jest.fn(async () => ({ id: WS, imageMediaId: current })),
    manager: { transaction: jest.fn(async (w: (m: typeof tx) => unknown) => w(tx)) },
    update: jest.fn(),
  };
  const memberRepo = { findOne: jest.fn(async () => ({ roleIds: ['r1'] })) };
  const roleRepo = {
    find: jest.fn(async () => [{ permissions: [CHANNEL_PERMISSIONS.MANAGE_WORKSPACE] }]),
  };
  const service = new ChannelService(
    workspaceRepo as never,
    {} as never,
    roleRepo as never,
    memberRepo as never,
    {} as never,
    {} as never,
    { publishChannelEvent: jest.fn() } as never
  );
  jest.spyOn(service as never, 'getWorkspaceMemberIds').mockResolvedValue([] as never);
  jest.spyOn(service as never, 'updateWorkspaceColumns').mockImplementation((async () => {
    events.push('write');
  }) as never);
  return { service, events };
}

describe('ChannelService.updateWorkspaceImage ownership', () => {
  const saved = global.fetch;
  afterEach(() => {
    global.fetch = saved;
  });
  const answer = (owned: string[]) =>
    (global.fetch = jest.fn(
      async () => new Response(JSON.stringify({ owned, refused: [] }), { status: 200 })
    ) as unknown as typeof fetch);

  it('re-reads the row FOR UPDATE, locks, asks ownership, then writes', async () => {
    const { service, events } = build(null);
    answer([IMG]);
    await service.updateWorkspaceImage(WS, 'actor', IMG);
    expect(events.slice(0, 3)).toEqual(['reread-for-update', 'lock', 'write']);
    expect(events).not.toContain('unqueue');
  });

  it('refuses an image the actor did not upload and writes nothing', async () => {
    const { service, events } = build(null);
    answer([]);
    await expect(service.updateWorkspaceImage(WS, 'actor', IMG)).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(events).not.toContain('write');
  });

  it('refuses when ownership cannot be read (503), writing nothing', async () => {
    const { service, events } = build(null);
    global.fetch = jest.fn(
      async () => new Response('{}', { status: 500 })
    ) as unknown as typeof fetch;
    await expect(service.updateWorkspaceImage(WS, 'actor', IMG)).rejects.toBeInstanceOf(
      ServiceUnavailableException
    );
    expect(events).not.toContain('write');
  });

  it('re-setting the image the community already shows needs no claim and no question', async () => {
    const { service, events } = build(IMG);
    global.fetch = jest.fn() as unknown as typeof fetch;
    await service.updateWorkspaceImage(WS, 'actor', IMG);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(events).not.toContain('lock');
    expect(events).toContain('write');
  });
});
