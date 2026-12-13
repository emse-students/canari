/// <reference types="jest" />

import { ConflictException, ForbiddenException } from '@nestjs/common';
import { InvitationsController } from './invitations.controller';
import { MembersController } from './members.controller';

/**
 * ONE ANSWER TO "WHERE DOES THIS CALLER STAND ON THIS GROUP" for the group-keyed routes of the
 * members and invitations controllers. Their three private gates (`assertCallerIsGroupMember` of
 * each controller, `assertCallerMayMutateMembership`) used to read the roster seat alone; they now
 * go through `standingOnGroupById`. A key-distribution group has NO roster rows, so every one of
 * these gates (add, remove, roster read, invite link, vouch, kick-stale-user and -device) refuses
 * it, whatever device rows its community members hold: the 403 of main, typed `key_distribution`.
 */

type Gate = (groupId: string, caller: string) => Promise<void>;

interface World {
  /** Whether the group row names a distribution scope (a Graine key group). */
  keyGroup: boolean;
  seat: { awaitingAdmission: boolean } | null;
  activeDevice: boolean;
}

function repos(world: World) {
  return {
    groupRepo: {
      findOne: jest.fn(async () =>
        world.keyGroup
          ? { id: 'g', distributionWorkspaceId: 'ws-1', distributionChannelId: null }
          : { id: 'g', distributionWorkspaceId: null, distributionChannelId: null }
      ),
    },
    groupMemberRepo: {
      findOne: jest.fn(async () => (world.seat ? { id: 's', ...world.seat } : null)),
      count: jest.fn().mockResolvedValue(1),
    },
    deviceGroupRepo: {
      findOne: jest.fn(async () => (world.activeDevice ? { id: 'd' } : null)),
    },
    logger: { log: jest.fn(), warn: jest.fn(), debug: jest.fn() },
  };
}

function members(world: World) {
  return Object.assign(Object.create(MembersController.prototype), repos(world)) as unknown as {
    assertCallerIsGroupMember: (g: string, c: string) => Promise<void>;
    assertCallerMayMutateMembership: (
      g: string,
      t: string,
      c: string,
      bootstrap: boolean
    ) => Promise<void>;
  };
}

function invitations(world: World) {
  return Object.assign(Object.create(InvitationsController.prototype), repos(world)) as unknown as {
    assertCallerIsGroupMember: (c: string, g: string) => Promise<void>;
  };
}

const GATES: { name: string; build: (w: World) => Gate }[] = [
  {
    name: 'members: the roster read (assertCallerIsGroupMember)',
    build: (w) => {
      const c = members(w);
      return (g, caller) => c.assertCallerIsGroupMember(g, caller);
    },
  },
  {
    name: 'members: the add and the remove (assertCallerMayMutateMembership)',
    build: (w) => {
      const c = members(w);
      return (g, caller) => c.assertCallerMayMutateMembership(g, 'target', caller, false);
    },
  },
  {
    name: 'invitations: the invite link, the vouch and the device routes (assertCallerIsGroupMember)',
    build: (w) => {
      const c = invitations(w);
      return (g, caller) => c.assertCallerIsGroupMember(caller, g);
    },
  },
];

describe.each(GATES)('$name', ({ build }) => {
  it('admits an admitted seat of an ordinary group', async () => {
    const gate = build({
      keyGroup: false,
      seat: { awaitingAdmission: false },
      activeDevice: false,
    });
    await expect(gate('g', 'alice')).resolves.toBeUndefined();
  });

  it('answers a seat awaiting admission the 409, never the 403', async () => {
    const gate = build({ keyGroup: false, seat: { awaitingAdmission: true }, activeDevice: false });
    await expect(gate('g', 'alice')).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses a stranger with the 403', async () => {
    const gate = build({ keyGroup: false, seat: null, activeDevice: false });
    await expect(gate('g', 'mallory')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a key-distribution group even to a caller with an ACTIVE device row: no roster, no destructive gate', async () => {
    const gate = build({ keyGroup: true, seat: null, activeDevice: true });
    await expect(gate('g', 'alice')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("refuses a roster seat on a key-distribution group: its roster is not this service's", async () => {
    const gate = build({ keyGroup: true, seat: { awaitingAdmission: false }, activeDevice: false });
    await expect(gate('g', 'alice')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
