/// <reference types="jest" />

import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { MembersController } from './members.controller';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { GroupMember } from '../entities/group-member.entity';
import { UserDismissedGroup } from '../entities/user-dismissed-group.entity';
import { Group } from '../entities/group.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';

/**
 * THE "DMs AND GROUPS (MLS)" GRID OF docs/wiki/moderation-authority.md, ASSERTED on the real
 * `assertCallerMayMutateMembership` (the one gate of both the add and the remove route).
 *
 * Columns of the page: AP (a platform admin who holds no seat), BM (a BDE moderator who holds no seat),
 * GM (any ADMITTED member), NM (a non-member). Every row is `{ grid, action, role, expected }`; the
 * parity guard (`.github/scripts/tests/moderation-grid-parity.test.mjs`) reads the `grid:` and
 * `action:` fields below against the page. The group's repository is the only seam: a seat exists
 * for GM and for nobody else, which is exactly what the page says decides.
 */

const REPO_ROOT = join(__dirname, '..', '..', '..', '..');
const GROUP = 'g-grid';
const TARGET = 'someone-else';

type Role = 'AP' | 'BM' | 'GM' | 'NM';
const CALLER: Record<Role, string> = {
  AP: 'grid-admin',
  BM: 'grid-bde-mod',
  GM: 'grid-member',
  NM: 'grid-outsider',
};

interface GridRow {
  grid: 'groups';
  action: string;
  cells?: Partial<Record<Role, boolean>>;
  /** A rule asserted elsewhere: the file and a string it must still hold. */
  delegated?: { file: string; needle: string };
}

const MAY_MUTATE: Partial<Record<Role, boolean>> = { AP: false, BM: false, GM: true, NM: false };

const ROWS: GridRow[] = [
  {
    grid: 'groups',
    action: 'Read',
    // Reading is a device matter; the server side is asserted by the history-read spec.
    delegated: {
      file: 'apps/chat-delivery-service/src/services/messaging.history-requester.spec.ts',
      needle: 'a global admin who is not a member is refused like any non-member',
    },
  },
  { grid: 'groups', action: 'Add someone', cells: MAY_MUTATE },
  { grid: 'groups', action: 'Remove someone', cells: MAY_MUTATE },
  {
    grid: 'groups',
    action: 'Group admin role',
    // No gap: the entity maps no `role` column (its drop is a held migration a release later), asserted below.
  },
  {
    grid: 'groups',
    action: 'Block',
    delegated: {
      file: 'apps/chat-delivery-service/src/controllers/members.controller.blocks.spec.ts',
      needle: 'refuses with USER_BLOCKED and writes nothing',
    },
  },
];

describe('THE MLS GROUPS GRID on assertCallerMayMutateMembership', () => {
  let controller: MembersController;
  let seats: Set<string>;

  const mutate = (caller: string, allowCreationBootstrap = false) =>
    (
      controller as unknown as {
        assertCallerMayMutateMembership: (
          g: string,
          t: string,
          c: string,
          b: boolean
        ) => Promise<void>;
      }
    ).assertCallerMayMutateMembership(GROUP, TARGET, caller, allowCreationBootstrap);

  beforeEach(async () => {
    seats = new Set([CALLER.GM]);
    const groupMemberRepo = {
      findOne: jest.fn(async ({ where }: { where: { userId: string } }) =>
        seats.has(where.userId) ? { id: 'seat', awaitingAdmission: false } : null
      ),
      count: jest.fn().mockResolvedValue(1),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [MembersController],
      providers: [
        { provide: getRepositoryToken(GroupMember), useValue: groupMemberRepo },
        { provide: getRepositoryToken(UserDismissedGroup), useValue: {} },
        { provide: getRepositoryToken(Group), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(KeyPackage), useValue: {} },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        { provide: getRepositoryToken(QueuedMessage), useValue: {} },
        { provide: getRepositoryToken(RevokedDevice), useValue: {} },
        { provide: getRepositoryToken(RevokedDeviceGroup), useValue: {} },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: {} },
        { provide: 'REDIS_CLIENT', useValue: { sadd: jest.fn() } },
        { provide: DataSource, useValue: { manager: { query: jest.fn() } } },
      ],
    })
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(MembersController);
    jest.spyOn(controller['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  for (const row of ROWS) {
    describe(`${row.grid}: ${row.action}`, () => {
      if (row.delegated) {
        const { file, needle } = row.delegated;
        it(`is asserted in ${file}`, () => {
          const path = join(REPO_ROOT, file);
          expect(existsSync(path)).toBe(true);
          expect(readFileSync(path, 'utf8')).toContain(needle);
        });
      }
      for (const [role, expected] of Object.entries(row.cells ?? {}) as [Role, boolean][]) {
        it(`${role}: ${expected ? 'yes' : 'no'}`, async () => {
          const outcome = await mutate(CALLER[role]).then(
            () => true,
            (e: unknown) => {
              if (e instanceof ForbiddenException) return false;
              throw e;
            }
          );
          expect(outcome).toBe(expected);
        });
      }
    });
  }

  it('a platform admin with a seat acts as a member, and without one is refused like anybody', async () => {
    seats.add(CALLER.AP);
    await expect(mutate(CALLER.AP)).resolves.toBeUndefined();
    seats.delete(CALLER.AP);
    await expect(mutate(CALLER.AP)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('the group-member entity maps no role column: every member is equal', () => {
    const source = readFileSync(
      join(__dirname, '..', 'entities', 'group-member.entity.ts'),
      'utf8'
    );
    // A mapped column is a decorator followed by the property; a doc comment naming `role:` is not.
    expect(source).not.toMatch(
      /@\w*Column\((?:[^()]|\([^()]*\))*\)\s*(?:readonly\s+)?role\b[?!]?\s*:/
    );
  });
});
