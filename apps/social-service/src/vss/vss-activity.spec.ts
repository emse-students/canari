import { Logger } from '@nestjs/common';
import { VssActivityService, activityRecipients } from './vss-activity';
import { quietActivityContent } from '../push/push-content';
import { ACTIVITY_TARGET } from '../push/push-target';

const accounts: Record<string, string | null> = {
  d1: 'ana',
  d2: 'ana',
  d3: 'bob',
  d4: 'cleo',
  d5: null,
};
const accountOf = (device: string) => accounts[device] ?? null;

describe('activityRecipients', () => {
  it('tells every referent who reads the dossier, once each, sorted', () => {
    expect(
      activityRecipients({
        readers: ['d4', 'd3', 'd1', 'd2'],
        depositor: null,
        accountOf,
        writer: null,
      })
    ).toEqual(['ana', 'bob', 'cleo']);
  });

  it('never tells the depositor, nor the referent who wrote, nor a device out of post', () => {
    expect(
      activityRecipients({
        readers: ['d1', 'd2', 'd3', 'd4', 'd5', 'dep'],
        depositor: 'dep',
        accountOf: (d) => (d === 'dep' ? 'depositor-account' : accountOf(d)),
        writer: 'ana',
      })
    ).toEqual(['bob', 'cleo']);
  });

  it('tells nobody when the writer is the only referent', () => {
    expect(
      activityRecipients({ readers: ['d1', 'd2'], depositor: null, accountOf, writer: 'ana' })
    ).toEqual([]);
  });
});

describe('VssActivityService', () => {
  let query: jest.Mock;
  let notifyContent: jest.Mock;
  let service: VssActivityService;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    query = jest.fn();
    notifyContent = jest.fn().mockResolvedValue(undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    service = new VssActivityService({ manager: { query } } as never, { notifyContent } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it('pushes the neutral content, and only to the accounts that did not switch it off (unset means on)', async () => {
    query.mockResolvedValue([{ r: 'bob' }]);
    await service.tell(['ana', 'bob']);
    expect(query.mock.calls[0][1]).toEqual([['ana', 'bob'], 'referent_activity']);
    expect(notifyContent).toHaveBeenCalledTimes(1);
    // Untraced: chat-delivery dates nothing of it (an anonymous writer's time).
    expect(notifyContent).toHaveBeenCalledWith('bob', quietActivityContent(), {
      target: ACTIVITY_TARGET,
      untraced: 'true',
    });
  });

  it('asks nobody and pushes nothing for an empty list', async () => {
    await service.tell([]);
    expect(query).not.toHaveBeenCalled();
    expect(notifyContent).not.toHaveBeenCalled();
  });

  it('never throws: a failed preference read tells nobody and says so, without an account', async () => {
    query.mockRejectedValue(new Error('db down for ana'));
    await expect(service.tell(['ana'])).resolves.toBeUndefined();
    expect(notifyContent).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('preference read failed'));
    expect(String(warn.mock.calls[0][0])).not.toContain('ana');
  });

  it('a failed push does not silence the next account, and is logged', async () => {
    query.mockResolvedValue([{ r: 'ana' }, { r: 'bob' }]);
    notifyContent.mockRejectedValueOnce(new Error('boom'));
    await expect(service.tell(['ana', 'bob'])).resolves.toBeUndefined();
    expect(notifyContent).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('a push failed'));
  });
});
