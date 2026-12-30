import type { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  STATE_WRITTEN_EVENT,
  announceStateRecordWritten,
  stateRecordAudience,
} from './sealed-state-audience';

const members = [
  { userId: 'admin', roleIds: ['r-admin'] },
  { userId: 'reader', roleIds: ['r-plain'] },
  { userId: 'plain', roleIds: ['r-plain'] },
];
const roles = [
  { id: 'r-admin', permissions: ['workspace.manage'] },
  { id: 'r-plain', permissions: [] },
];

describe('stateRecordAudience - exactly who the record is served to', () => {
  it('a community or roles record goes to every member', () => {
    for (const kind of ['community', 'roles'] as const) {
      expect(stateRecordAudience(kind, members, roles, null)).toEqual(['admin', 'reader', 'plain']);
    }
  });

  it('a public salon goes to every member', () => {
    expect(
      stateRecordAudience('salon', members, roles, { isPrivate: false, allowedUsers: [] })
    ).toEqual(['admin', 'reader', 'plain']);
  });

  it('a private salon goes to its readers and the community managers, never another member', () => {
    // MUTATION: returning every member for a salon names a private salon's record to who cannot read it.
    expect(
      stateRecordAudience('salon', members, roles, { isPrivate: true, allowedUsers: ['reader'] })
    ).toEqual(['admin', 'reader']);
  });

  it('a salon that is gone has no audience', () => {
    expect(stateRecordAudience('salon', members, roles, null)).toEqual([]);
  });
});

describe('announceStateRecordWritten', () => {
  const warn = jest.fn();
  const logger = { debug: jest.fn(), log: jest.fn(), warn } as unknown as Logger;
  const em = (rows: unknown[]) =>
    ({
      getRepository: () => ({ find: async () => rows, findOne: async () => null }),
    }) as unknown as EntityManager;

  it('publishes ids only to the audience', async () => {
    const publish = jest.fn().mockResolvedValue(true);
    await announceStateRecordWritten(
      logger,
      { publishChannelEvent: publish },
      em(members),
      'ws-1',
      'community',
      null
    );
    expect(publish).toHaveBeenCalledWith(
      STATE_WRITTEN_EVENT,
      { workspaceId: 'ws-1', kind: 'community' },
      ['admin', 'reader', 'plain']
    );
  });

  it('logs and swallows a publish failure', async () => {
    const publish = jest.fn().mockRejectedValue(new Error('down'));
    await expect(
      announceStateRecordWritten(
        logger,
        { publishChannelEvent: publish },
        em(members),
        'ws-1',
        'roles',
        null
      )
    ).resolves.toBe('failed');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('FAILED'));
  });
});
describe('announceStateRecordWritten - the real outcome', () => {
  const warn = jest.fn();
  const log = jest.fn();
  const logger = { debug: jest.fn(), log, warn } as unknown as Logger;
  const em = (rows: unknown[]) =>
    ({
      getRepository: () => ({ find: async () => rows, findOne: async () => null }),
    }) as unknown as EntityManager;
  const mem = [{ userId: 'a', roleIds: [] }];
  afterEach(() => {
    warn.mockClear();
  });

  it('reports a publish Redis could not send as failed, never as announced', async () => {
    log.mockClear();
    const outcome = await announceStateRecordWritten(
      logger,
      { publishChannelEvent: jest.fn().mockResolvedValue(false) },
      em(mem),
      'ws-1',
      'community',
      null
    );
    expect(outcome).toBe('failed');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('NOT SENT'));
    expect(log).not.toHaveBeenCalled();
  });

  it('reports a thrown audience read as failed', async () => {
    const bad = {
      getRepository: () => ({
        find: async () => {
          throw new Error('db gone');
        },
      }),
    } as unknown as EntityManager;
    expect(
      await announceStateRecordWritten(
        logger,
        { publishChannelEvent: jest.fn() },
        bad,
        'ws-1',
        'roles',
        null
      )
    ).toBe('failed');
  });
});
