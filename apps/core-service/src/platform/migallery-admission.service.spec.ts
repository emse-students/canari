/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { AuthSession } from '../auth/entities/auth-session.entity';
import type { MiconnectReaderClient } from '../auth/handoff/miconnect-reader.client';
import { MiconnectReadError } from '../auth/handoff/miconnect-reader.client';
import type { User } from '../users/entities/user.entity';
import { MigalleryAdmissionService } from './migallery-admission.service';

/** WHETHER MIGALLERY ADMITS A PERSON, for the profile-photo invite: refused hides it, unknown shows it. */
describe('MigalleryAdmissionService', () => {
  const ID = 'u1';
  const baseUser = {
    id: ID,
    miconnectUuid: 'uuid-1',
    cursus: [{ formation: 'ICM', promo: 2019 }],
    posts: [],
    alumniLinked: true,
  };
  /** Facts of an alumnus whose free window (2019 + 5 -> 2024-08-31) is closed. */
  const closedWindow = {
    promos: [2019],
    posts: [] as string[],
    alumni: null,
    formations: ['ICM'],
    groups: [] as string[],
  };

  let user: object | null;
  let stamp: string | null;
  let facts: typeof closedWindow;
  let gateBindings: number;
  let findAccount: jest.Mock;
  let applicationAccess: jest.Mock;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  function build(): MigalleryAdmissionService {
    const qb = {
      select: () => qb,
      where: () => qb,
      getRawOne: async () => ({ at: stamp }),
    };
    const service = new MigalleryAdmissionService(
      { findOne: jest.fn(async () => user) } as unknown as Repository<User>,
      { createQueryBuilder: () => qb } as unknown as Repository<AuthSession>,
      { findAccount, applicationAccess } as unknown as MiconnectReaderClient
    );
    service.now = () => new Date('2026-12-26T12:00:00Z');
    return service;
  }

  beforeEach(() => {
    user = { ...baseUser };
    stamp = '2026-12-01T10:00:00.000Z';
    facts = { ...closedWindow };
    gateBindings = 2;
    findAccount = jest.fn(async () => ({ pk: 7, uid: ID, isActive: true, facts }));
    applicationAccess = jest.fn(async () => ({
      gateBindings,
      enabledBindings: 0,
      flowBindings: 0,
    }));
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('refuses a person past their window with no post, cotisant read or group', async () => {
    await expect(build().admits(ID)).resolves.toBe(false);
  });

  it('admits inside the window, with a post, or with the acces-migallery group', async () => {
    for (const patch of [
      { promos: [2024] },
      { posts: ['ALUMNI'] },
      { groups: ['acces-migallery'] },
    ]) {
      facts = { ...closedWindow, ...patch };
      await expect(build().admits(ID)).resolves.toBe(true);
    }
  });

  it('answers unknown (null) and ACCUSES when MiConnect cannot be read: no guess from the promo', async () => {
    findAccount.mockRejectedValue(new MiconnectReadError('unreachable', 'no answer'));
    await expect(build().admits(ID)).resolves.toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('unreadable - invite shown'));
  });

  it('answers unknown when the gallery gate is not in its recognised shape', async () => {
    gateBindings = 0;
    await expect(build().admits(ID)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no recognised Alumni gate'));
  });

  it('answers unknown when the account has no MiConnect uuid or leads to another account', async () => {
    user = { ...baseUser, miconnectUuid: null };
    await expect(build().admits(ID)).resolves.toBeNull();
    user = { ...baseUser };
    findAccount.mockResolvedValue({ pk: 7, uid: 'someone-else', isActive: true, facts });
    await expect(build().admits(ID)).resolves.toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('another account'));
  });

  it('reads MiConnect once while the durable state is unchanged, and again when it changes', async () => {
    const service = build();
    await service.admits(ID);
    await service.admits(ID);
    expect(findAccount).toHaveBeenCalledTimes(1);
    // A new sign-in (a newer session) voids the entry...
    stamp = '2026-12-26T08:00:00.000Z';
    await service.admits(ID);
    expect(findAccount).toHaveBeenCalledTimes(2);
    // ...and so does a rewritten profile column.
    user = { ...baseUser, posts: ['ALUMNI'] };
    await service.admits(ID);
    expect(findAccount).toHaveBeenCalledTimes(3);
  });

  it('recomputes the verdict from the cached facts on the date, with no expiry: a window closing flips it', async () => {
    facts = { ...closedWindow, promos: [2021] }; // window open until 2026-08-31 -> closed by 2026-12-26
    const service = build();
    service.now = () => new Date('2026-08-30T12:00:00Z');
    await expect(service.admits(ID)).resolves.toBe(true);
    service.now = () => new Date('2026-09-02T12:00:00Z');
    await expect(service.admits(ID)).resolves.toBe(false);
    expect(findAccount).toHaveBeenCalledTimes(1);
  });

  it('never caches an unreadable answer: the next call asks again', async () => {
    findAccount.mockRejectedValueOnce(new MiconnectReadError('refused', '403'));
    const service = build();
    await expect(service.admits(ID)).resolves.toBeNull();
    await expect(service.admits(ID)).resolves.toBe(false);
    expect(findAccount).toHaveBeenCalledTimes(2);
  });
});
