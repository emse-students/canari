import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { GalleryInvitationController } from './gallery-invitation.controller';
import { GalleryInvitationService, flagOptedOut } from './gallery-invitation.service';

beforeEach(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterEach(() => jest.restoreAllMocks());

/** A db whose queries answer from `answers`, in order; every call is recorded. */
const dbOf = (...answers: unknown[]) => {
  const query = jest.fn();
  for (const a of answers) query.mockResolvedValueOnce(a);
  return { query } as never as { query: jest.Mock };
};

describe('GalleryInvitationService.shouldInvite', () => {
  it('is false for an account never flagged, without reading its preferences', async () => {
    const db = dbOf([]);
    expect(await new GalleryInvitationService(db as never).shouldInvite('u')).toBe(false);
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it('is false once the invitation was answered', async () => {
    const db = dbOf([{ answeredAt: new Date() }]);
    expect(await new GalleryInvitationService(db as never).shouldInvite('u')).toBe(false);
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it('is true for an open flag while the category is still off', async () => {
    const db = dbOf([{ answeredAt: null }], []);
    expect(await new GalleryInvitationService(db as never).shouldInvite('u')).toBe(true);
  });

  it('is false for an open flag when the account turned the category on by itself', async () => {
    const db = dbOf([{ answeredAt: null }], [{ userId: 'u' }]);
    expect(await new GalleryInvitationService(db as never).shouldInvite('u')).toBe(false);
  });

  it('lets a failed read throw: the route answers 5xx and no card is drawn', async () => {
    const db = { query: jest.fn().mockRejectedValue(new Error('down')) };
    await expect(new GalleryInvitationService(db as never).shouldInvite('u')).rejects.toThrow(
      'down'
    );
  });
});

describe('GalleryInvitationService.answer', () => {
  it('only ever updates an open row, and never inserts', async () => {
    const db = dbOf([[{ '?column?': 1 }], 1]);
    await new GalleryInvitationService(db as never).answer('u');
    const sql = String(db.query.mock.calls[0][0]);
    expect(sql).toMatch(/UPDATE gallery_notice_invitations/);
    expect(sql).toMatch(/"answeredAt" IS NULL/);
    expect(sql).not.toMatch(/INSERT/);
  });
});

describe('flagOptedOut', () => {
  it('writes nothing for no account', async () => {
    const em = { query: jest.fn() };
    expect(await flagOptedOut(em, [])).toBe(0);
    expect(em.query).not.toHaveBeenCalled();
  });

  it('inserts the account id alone and never touches an existing row', async () => {
    const em = { query: jest.fn().mockResolvedValue([{ '?column?': 1 }]) };
    expect(await flagOptedOut(em, ['a', 'b'])).toBe(1);
    const [sql, params] = em.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/ON CONFLICT DO NOTHING/);
    expect(sql).not.toMatch(/UPDATE|answeredAt/);
    expect(params).toEqual([['a', 'b']]);
  });
});

describe('GalleryInvitationController', () => {
  it('answers the caller own status, and records the answer for the caller only', async () => {
    const service = { shouldInvite: jest.fn().mockResolvedValue(true), answer: jest.fn() };
    const controller = new GalleryInvitationController(service as never);
    expect(await controller.status('me')).toEqual({ invite: true });
    expect(service.shouldInvite).toHaveBeenCalledWith('me');
    expect(await controller.answer('me')).toEqual({ ok: true });
    expect(service.answer).toHaveBeenCalledWith('me');
  });
});
