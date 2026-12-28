/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { DataSource, SelectQueryBuilder, type Repository } from 'typeorm';
import { AuthSession } from '../auth/entities/auth-session.entity';
import type { MiconnectReaderClient } from '../auth/handoff/miconnect-reader.client';
import { MiconnectReadError } from '../auth/handoff/miconnect-reader.client';
import type { User } from '../users/entities/user.entity';
import { MigalleryAdmissionService, ADMISSION_CACHE_MAX } from './migallery-admission.service';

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

  let user: Record<string, unknown> | null;
  let configured: boolean;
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
      {
        findAccount,
        applicationAccess,
        config: () => (configured ? { baseUrl: 'x', token: 'y' } : null),
      } as unknown as MiconnectReaderClient
    );
    service.now = () => new Date('2026-12-26T12:00:00Z');
    return service;
  }

  beforeEach(() => {
    user = { ...baseUser };
    configured = true;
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

  it('remembers an unknown answer under the same key: one call and one line, not one per app opening', async () => {
    findAccount.mockRejectedValue(new MiconnectReadError('unreachable', 'no answer'));
    const service = build();
    for (let i = 0; i < 5; i++) await expect(service.admits(ID)).resolves.toBeNull();
    expect(findAccount).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    // A changed key (a new sign-in) asks again.
    stamp = '2026-12-27T08:00:00.000Z';
    await service.admits(ID);
    expect(findAccount).toHaveBeenCalledTimes(2);
  });

  it('is quiet on an estate with no reader token: one startup line, no MiConnect call, invite shown', async () => {
    configured = false;
    const log = jest.spyOn(Logger.prototype, 'log');
    const service = build();
    for (let i = 0; i < 3; i++) await expect(service.admits(ID)).resolves.toBeNull();
    expect(findAccount).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('answers unknown when the gallery gate is not in its recognised shape, and says it once', async () => {
    gateBindings = 0;
    const service = build();
    await expect(service.admits(ID)).resolves.toBeNull();
    await expect(service.admits(ID)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no recognised Alumni gate'));
  });

  it('answers unknown, with its warn, when the account has no MiConnect uuid', async () => {
    user = { ...baseUser, miconnectUuid: null };
    await expect(build().admits(ID)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no MiConnect uuid'));
    expect(findAccount).not.toHaveBeenCalled();
  });

  it('answers unknown, accusing, when the uuid leads to another account', async () => {
    findAccount.mockResolvedValue({ pk: 7, uid: 'someone-else', isActive: true, facts });
    await expect(build().admits(ID)).resolves.toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('another account'));
  });

  it('keeps one entry per user: two accounts never share facts', async () => {
    const byUser: Record<string, object> = {
      u1: { ...closedWindow },
      u2: { ...closedWindow, posts: ['ALUMNI'] },
    };
    findAccount.mockImplementation(async (uuid: string) => {
      const id = uuid === 'uuid-1' ? 'u1' : 'u2';
      return { pk: 7, uid: id, isActive: true, facts: byUser[id] };
    });
    const service = build();
    await expect(service.admits('u1')).resolves.toBe(false);
    user = { ...baseUser, id: 'u2', miconnectUuid: 'uuid-2' };
    await expect(service.admits('u2')).resolves.toBe(true);
    user = { ...baseUser };
    await expect(service.admits('u1')).resolves.toBe(false);
    expect(findAccount).toHaveBeenCalledTimes(2);
    expect(ADMISSION_CACHE_MAX).toBeGreaterThan(2);
  });

  it('keys on the real session query (valid columns of AuthSession) and on the uuid', async () => {
    const ds = new DataSource({ type: 'postgres', entities: [AuthSession] });
    await (ds as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
    const real = ds.getRepository(AuthSession);
    const stamps: Record<string, string> = { u1: '2026-12-01T10:00:00.000Z' };
    let sql = '';
    jest.spyOn(SelectQueryBuilder.prototype, 'getRawOne').mockImplementation(async function (
      this: SelectQueryBuilder<object>
    ) {
      const [query, params] = this.getQueryAndParameters();
      sql = query;
      return { at: stamps[String(params[0])] ?? null };
    });
    const service = new MigalleryAdmissionService(
      { findOne: jest.fn(async () => user) } as unknown as Repository<User>,
      real,
      { findAccount, applicationAccess, config: () => ({}) } as unknown as MiconnectReaderClient
    );
    service.now = () => new Date('2026-12-26T12:00:00Z');
    await service.admits(ID);
    expect(sql).toContain('MAX(s."createdAt")');
    expect(sql).toContain('"auth_sessions"');
    expect(sql).toContain('"userId"');
    await service.admits(ID);
    expect(findAccount).toHaveBeenCalledTimes(1);
    stamps.u1 = '2026-12-27T10:00:00.000Z';
    await service.admits(ID);
    expect(findAccount).toHaveBeenCalledTimes(2);
    user = { ...baseUser, miconnectUuid: 'uuid-new' };
    await service.admits(ID);
    expect(findAccount).toHaveBeenCalledTimes(3);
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
});
