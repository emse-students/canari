/// <reference types="jest" />

import { BadRequestException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { GroupsController } from '../controllers/groups.controller';
import { MessagingService } from '../services/messaging.service';
import type { QueuedMessage } from '../entities/queued-message.entity';
import { creationStatesAGroupName, servedConversationName } from './sealed-group-name';
import { resolveGroupInvitePreview } from './group-invite';

/**
 * SEALED NAMES, SLICE C: THE SERVER KNOWS NO GROUP'S NAME (docs/wiki/protocols/sealed-names.md).
 *
 * Principle 1 of the charter: a group's name is carried by its members' MLS frames. From this slice
 * the server refuses one at creation, has no rename route, and answers none - the list and the group
 * row (`servedConversationName`, asserted in their own specs), the invite preview and the push. A
 * DM's `name` is its canonical `self::peer` key, an id pair, and is kept.
 */
describe('sealed names, slice C', () => {
  describe('servedConversationName', () => {
    it('answers no name for a group, whatever the column holds', () => {
      expect(servedConversationName({ isGroup: true, name: 'Club photo' })).toBe('');
    });

    // THE BUILDS THE FLOOR STILL ADMITS (1.8.6 to 1.9.0-alpha.6) label a joined group
    // `str(row.name) ?? senderNorm` (`groupMetaOfRow`, `upsertConversation`): a `null` fell through to
    // the SENDER's id. The empty string must survive that derivation, run here as those builds run it.
    it("survives a floor build's Welcome derivation: never the sender's id", () => {
      const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
      const served = servedConversationName({ isGroup: true, name: 'Club photo' });
      expect(str(served) ?? 'sender-id').toBe('');
    });

    it("answers a DM's canonical key, and null for a self conversation", () => {
      expect(servedConversationName({ isGroup: false, name: 'alice::bob' })).toBe('alice::bob');
      expect(servedConversationName({ isGroup: false, name: undefined })).toBeNull();
    });
  });

  describe('creationStatesAGroupName', () => {
    it('refuses a name on a group, stated or defaulted, and on a self conversation', () => {
      expect(creationStatesAGroupName({ name: 'Club photo' })).toBe(true);
      expect(creationStatesAGroupName({ name: 'Club photo', isGroup: true })).toBe(true);
      expect(creationStatesAGroupName({ name: 42, isGroup: true })).toBe(true);
      expect(creationStatesAGroupName({ name: 'x', isGroup: false, kind: 'self' })).toBe(true);
    });

    it("keeps a DM's key, and a group that states none", () => {
      expect(creationStatesAGroupName({ name: 'alice::bob', isGroup: false })).toBe(false);
      expect(
        creationStatesAGroupName({ name: 'alice::bob', isGroup: false, kind: 'conversation' })
      ).toBe(false);
      expect(creationStatesAGroupName({ isGroup: true })).toBe(false);
      expect(creationStatesAGroupName({ name: null, isGroup: true })).toBe(false);
      // A blank name names nothing: builds of "Mes notes" sent `name: ''`.
      expect(creationStatesAGroupName({ name: '', isGroup: true })).toBe(false);
      expect(creationStatesAGroupName({ name: ' ', isGroup: false, kind: 'self' })).toBe(false);
    });
  });

  describe('POST mls/groups', () => {
    function controller() {
      const save = jest.fn(async (v: unknown) => v);
      const tx = {
        query: jest.fn(),
        getRepository: () => ({
          findOne: jest.fn(async () => null),
          create: (v: unknown) => v,
          save,
        }),
      };
      const groupRepo = {
        create: jest.fn((v: unknown) => v),
        save,
        manager: { transaction: async (run: (t: unknown) => unknown) => run(tx) },
      };
      const messaging = { deviceAddressability: jest.fn() };
      const c = new GroupsController(
        groupRepo as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        messaging as never
      );
      const warn = jest.spyOn(c['logger'], 'warn').mockImplementation(() => undefined);
      jest.spyOn(c['logger'], 'log').mockImplementation(() => undefined);
      return { c, groupRepo, messaging, warn };
    }

    afterEach(() => jest.restoreAllMocks());

    it('refuses a group name 400 GROUP_NAME_REFUSED before anything is written, never printing it', async () => {
      const { c, groupRepo, messaging, warn } = controller();

      const refusal = await c
        .createGroup(
          { name: 'Club photo', createdBy: 'alice', isGroup: true, creatorDeviceId: 'd-1' },
          'alice'
        )
        .catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(BadRequestException);
      expect((refusal as BadRequestException).getResponse()).toMatchObject({
        code: 'GROUP_NAME_REFUSED',
      });
      expect(groupRepo.save).not.toHaveBeenCalled();
      expect(messaging.deviceAddressability).not.toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0])).toContain('REFUSED a group name');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('Club photo');
    });

    it('writes a DM with its canonical key, and a group with no name', async () => {
      const { c, groupRepo } = controller();

      const dm = await c.createGroup(
        { name: 'alice::bob', createdBy: 'alice', isGroup: false },
        'alice'
      );
      const group = await c.createGroup({ createdBy: 'alice', isGroup: true }, 'alice');

      expect(groupRepo.save.mock.calls[0][0]).toMatchObject({ name: 'alice::bob', isGroup: false });
      expect(dm).toMatchObject({ name: 'alice::bob', isGroup: false });
      expect((groupRepo.save.mock.calls[1][0] as { name?: string }).name).toBeUndefined();
      expect(group).toMatchObject({ name: '', isGroup: true });
    });
  });

  it('has no rename route: no handler answers PATCH mls/groups/:groupId', () => {
    const proto = GroupsController.prototype as unknown as Record<string, unknown>;
    const routes = Object.getOwnPropertyNames(proto)
      .filter((k) => typeof proto[k] === 'function')
      .map((k) => ({
        path: Reflect.getMetadata(PATH_METADATA, proto[k] as object) as string | undefined,
        method: Reflect.getMetadata(METHOD_METADATA, proto[k] as object) as number | undefined,
      }))
      .filter((r) => r.path !== undefined);

    // The other routes of the controller ARE read, so an empty list would not pass.
    expect(routes).toContainEqual({
      path: 'mls/groups/:groupId/image',
      method: RequestMethod.PATCH,
    });
    expect(routes).not.toContainEqual({ path: 'mls/groups/:groupId', method: RequestMethod.PATCH });
    expect(Object.getOwnPropertyNames(proto)).not.toContain('renameGroup');
  });

  it('the invite preview names no group', async () => {
    const inviteRepo = {
      findOne: jest.fn().mockResolvedValue({ token: 't', groupId: 'g-1', revoked: false, uses: 0 }),
    };
    const groupRepo = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 'g-1', name: 'Club photo', isGroup: true, imageMediaId: 'm-1' }),
    };

    const preview = await resolveGroupInvitePreview(inviteRepo as never, groupRepo as never, 't');

    expect(preview).toEqual({ valid: true, groupId: 'g-1', imageMediaId: 'm-1' });
  });

  it('the message push carries an empty groupName and never reads the column', async () => {
    const findOne = jest.fn().mockResolvedValue({ name: 'Club photo', isGroup: true });
    const service = Object.create(MessagingService.prototype) as MessagingService;
    Object.assign(service, {
      groupRepo: { findOne, manager: { query: jest.fn().mockResolvedValue([]) } },
      logger: { log: jest.fn(), warn: jest.fn() },
    });
    const queued = {
      id: 'q-1',
      recipientId: 'bob',
      isWelcome: false,
      createdAt: new Date(0),
    } as unknown as QueuedMessage;

    // `silent`, so no preference is read: only the group row and the sender's name.
    const input = await service.describeQueuedFrame(queued, 'g-1', 'alice', true, 'trace');

    expect(input.groupName).toBe('');
    expect(input.isGroup).toBe(true);
    expect(findOne.mock.calls[0][0].select).not.toHaveProperty('name');
  });
});
