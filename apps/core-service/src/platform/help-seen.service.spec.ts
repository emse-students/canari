/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { HelpSeenService } from './help-seen.service';
import { HelpSeenController } from './help-seen.controller';
import type { Repository } from 'typeorm';
import type { HelpSeen } from './entities/help-seen.entity';
import type { User } from '../users/entities/user.entity';
import type { MigalleryAdmissionService } from './migallery-admission.service';

/** The read keeps only ids the CURRENT allowlist names; the write is an insert that ignores a repeat. */
describe('HelpSeenService', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('hands back only the ids the allowlist still names, with their server-side age', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-30T00:00:00Z'));
    const repo = {
      find: jest.fn(async () => [
        { helpId: 'welcome-tour', seenAt: new Date('2026-11-29T23:00:00Z') },
        { helpId: 'retired-hint', seenAt: new Date('2026-01-01T00:00:00Z') },
      ]),
    };
    const service = new HelpSeenService(
      repo as unknown as Repository<HelpSeen>,
      {} as Repository<User>,
      { admits: jest.fn(async () => true) } as unknown as MigalleryAdmissionService
    );
    await expect(service.seenWithAges('u1')).resolves.toEqual({
      seen: ['welcome-tour'],
      ageSeconds: { 'welcome-tour': 3600 },
    });
    expect(repo.find).toHaveBeenCalledWith({
      where: { userId: 'u1' },
      select: { helpId: true, seenAt: true },
    });
    jest.useRealTimers();
  });

  it('writes with ON CONFLICT DO NOTHING, so a repeat changes nothing', async () => {
    const qb = {
      insert: jest.fn(() => qb),
      values: jest.fn(() => qb),
      orIgnore: jest.fn(() => qb),
      execute: jest.fn(async () => undefined),
    };
    const repo = { createQueryBuilder: jest.fn(() => qb) };
    const service = new HelpSeenService(
      repo as unknown as Repository<HelpSeen>,
      {} as Repository<User>,
      { admits: jest.fn(async () => true) } as unknown as MigalleryAdmissionService
    );
    await service.markSeen('u1', 'welcome-tour');
    expect(qb.values).toHaveBeenCalledWith({ userId: 'u1', helpId: 'welcome-tour' });
    expect(qb.orIgnore).toHaveBeenCalled();
  });
});

/** The profile-photo prompt's gate (TEMPORARY, owner 2026-11-10): ICM at Saint-Etienne only. */
describe('HelpSeenService.profilePhotoPromptEligible', () => {
  const ENV = 'PROFILE_PHOTO_PROMPT_SPACES';
  const saved = process.env[ENV];
  afterEach(() => {
    if (saved === undefined) delete process.env[ENV];
    else process.env[ENV] = saved;
    jest.restoreAllMocks();
  });

  /** A service built AFTER the variable is set, over a users repo answering `profile`. */
  function serviceFor(
    value: string | undefined,
    profile: object | null,
    verdict: boolean | null = true,
    reminderSeen: object | null = null
  ) {
    if (value === undefined) delete process.env[ENV];
    else process.env[ENV] = value;
    const users = { findOne: jest.fn(async () => profile) };
    const gallery = { admits: jest.fn(async () => verdict) };
    const repo = { findOne: jest.fn(async () => reminderSeen) };
    const service = new HelpSeenService(
      repo as unknown as Repository<HelpSeen>,
      users as unknown as Repository<User>,
      gallery as unknown as MigalleryAdmissionService
    );
    return { service, users, gallery, repo };
  }
  const icmStEtienne = {
    id: 'u1',
    campus: 'saint-etienne',
    cursus: [{ formation: 'ICM', promo: 2027, campus: 'saint-etienne' }],
  };

  it('prompts an ICM account at Saint-Etienne', async () => {
    const { service } = serviceFor('ICM:saint-etienne', icmStEtienne);
    await expect(service.profilePhotoPromptEligible('u1')).resolves.toBe(true);
  });

  it('hides the invite from an account MiGallery refuses, and says so', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, gallery } = serviceFor('ICM:saint-etienne', icmStEtienne, false);
    await expect(service.profilePhotoPromptEligible('u1')).resolves.toBe(false);
    expect(gallery.admits).toHaveBeenCalledWith('u1');
    expect(log).not.toHaveBeenCalled(); // an expected repeating state: debug, never a line per visit
  });

  it('asks nothing of MiConnect once the reminder was shown: the prompt is over', async () => {
    const { service, gallery } = serviceFor('ICM:saint-etienne', icmStEtienne, false, {
      userId: 'u1',
    });
    await expect(service.profilePhotoPromptEligible('u1')).resolves.toBe(false);
    expect(gallery.admits).not.toHaveBeenCalled();
  });

  it('shows the invite when the gallery answer is unknown (no guess), and asks nothing of a space not eligible', async () => {
    const unknown = serviceFor('ICM:saint-etienne', icmStEtienne, null);
    await expect(unknown.service.profilePhotoPromptEligible('u1')).resolves.toBe(true);
    const gardanne = serviceFor(
      'ICM:saint-etienne',
      {
        ...icmStEtienne,
        campus: 'gardanne',
        cursus: [{ formation: 'ICM', promo: 2027, campus: 'gardanne' }],
      },
      false
    );
    await expect(gardanne.service.profilePhotoPromptEligible('u1')).resolves.toBe(false);
    expect(gardanne.gallery.admits).not.toHaveBeenCalled();
  });

  it('prompts ICM among several formations, but not ICM at Gardanne', async () => {
    const both = {
      ...icmStEtienne,
      cursus: [{ formation: 'ISMIN', promo: 2025, campus: 'gardanne' }, ...icmStEtienne.cursus],
    };
    await expect(
      serviceFor('ICM:saint-etienne', both).service.profilePhotoPromptEligible('u1')
    ).resolves.toBe(true);
    await expect(
      serviceFor('ICM:saint-etienne', {
        ...icmStEtienne,
        campus: 'gardanne',
        cursus: [{ formation: 'ICM', promo: 2027, campus: 'gardanne' }],
      }).service.profilePhotoPromptEligible('u1')
    ).resolves.toBe(false);
  });

  it('does not prompt another formation at Saint-Etienne, nor staff with no cursus or no campus', async () => {
    for (const profile of [
      { ...icmStEtienne, cursus: [{ formation: 'ISMIN', promo: 2027, campus: 'gardanne' }] },
      { ...icmStEtienne, cursus: [] },
      // An entry with no campus opens nothing (D6 amended: the couple is the entry's own).
      { ...icmStEtienne, cursus: [{ formation: 'ICM', promo: 2027 }] },
      null,
    ]) {
      await expect(
        serviceFor('ICM:saint-etienne', profile).service.profilePhotoPromptEligible('u1')
      ).resolves.toBe(false);
    }
  });

  it('answers false and warns when the profile read rejects, instead of failing', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, users } = serviceFor('ICM:saint-etienne', icmStEtienne);
    users.findOne.mockRejectedValueOnce(new Error('connection lost'));
    await expect(service.profilePhotoPromptEligible('u1')).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('connection lost'));
  });

  it('keeps the seen read answering when the profile read rejects (through the controller)', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const { service, users } = serviceFor('ICM:saint-etienne', icmStEtienne);
    users.findOne.mockRejectedValueOnce(new Error('boom'));
    const repo = {
      find: jest.fn(async () => [{ helpId: 'welcome-tour', seenAt: new Date() }]),
    };
    (service as unknown as { repo: unknown }).repo = repo;
    const controller = new HelpSeenController(service);
    await expect(controller.list('u1')).resolves.toMatchObject({
      seen: ['welcome-tour'],
      profilePhotoPromptEligible: false,
    });
  });

  it('prompts nobody when the variable is unset or empty, without reading a profile', async () => {
    for (const value of [undefined, '', '  ']) {
      const { service, users } = serviceFor(value, icmStEtienne);
      await expect(service.profilePhotoPromptEligible('u1')).resolves.toBe(false);
      expect(users.findOne).not.toHaveBeenCalled();
    }
  });

  it('prompts nobody on a value that does not parse, and says so loudly at boot', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    // Only the SHAPE is judged since the grid is data (WP-D1b): a slug is letters, digits and dashes.
    for (const value of ['ICM:saint etienne', 'ICM', ':gardanne', 'ICM:saint-etienne,oops']) {
      const { service } = serviceFor(value, icmStEtienne);
      service.onModuleInit();
      await expect(service.profilePhotoPromptEligible('u1')).resolves.toBe(false);
    }
    expect(error).toHaveBeenCalledTimes(4);
    // A well-formed couple the grid does not hold matches nobody's cursus: nobody, never everybody.
    const { service } = serviceFor('NOPE:gardanne', icmStEtienne);
    await expect(service.profilePhotoPromptEligible('u1')).resolves.toBe(false);
  });

  it('logs once at boot what the variable resolved to', () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    serviceFor('ICM:saint-etienne', null).service.onModuleInit();
    serviceFor(undefined, null).service.onModuleInit();
    expect(log).toHaveBeenNthCalledWith(1, expect.stringContaining('= ICM:saint-etienne'));
    expect(log).toHaveBeenNthCalledWith(2, expect.stringContaining('(unset) - nobody is prompted'));
  });
});
