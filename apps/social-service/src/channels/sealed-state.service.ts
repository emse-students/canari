import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { NOT_A_COMMUNITY_MEMBER, communityRefusal } from './community-refusals';
import { channelIsListedFor, rolesGrantManageWorkspace } from './channel.service';
import { ChannelRole } from './entities/channel-role.entity';
import { Channel } from './entities/channel.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { SealedStateRecord, type SealedStateKind } from './entities/sealed-state-record.entity';

/** One record as it is served: ciphertext and the clear columns, never a seed or a plaintext. */
/** A scope whose record was erased with its minter: its counter floor only, no body (a tombstone). */
export interface SealedStateTombstoneView {
  kind: SealedStateKind;
  channelId: string | null;
  counter: number;
}

export interface SealedStateRecordView {
  id: string;
  kind: SealedStateKind;
  workspaceId: string;
  channelId: string | null;
  counter: number;
  sessionId: string;
  minterUserId: string;
  basedOnPlainRev: number;
  originHint: 'authored' | 'mirrored';
  nonce: string;
  ciphertext: string;
  signature: string;
  updatedAt: string;
}

/**
 * Serves the sealed community state records (sealed-names, slice E1a: READ ONLY - the writer is E1b).
 *
 * Each record is served under EXACTLY the rule of the plaintext it mirrors: a community's and its
 * roles' to the community's members (as `listWorkspacesForUser` serves the name), a salon's to
 * whoever the salon LIST shows it to ({@link channelIsListedFor}: a reader, or a community manager,
 * who keeps seeing a private salon they have not joined) - the same pure function the salon list
 * uses, so the two cannot answer differently. Only `current` rows are ever served;
 * a `pending` write is not readable until its seed is confirmed distributed.
 */
@Injectable()
export class SealedStateService {
  private readonly logger = new Logger(SealedStateService.name);

  constructor(
    @InjectRepository(SealedStateRecord) private readonly records: Repository<SealedStateRecord>,
    @InjectRepository(ChannelMember) private readonly members: Repository<ChannelMember>,
    @InjectRepository(Channel) private readonly channels: Repository<Channel>,
    @InjectRepository(ChannelRole) private readonly roles: Repository<ChannelRole>
  ) {}

  /**
   * Every current record of `workspaceId` the caller may read.
   *
   * `em` runs every read of the list on ONE manager (the state snapshot's transaction).
   *
   * @throws ForbiddenException when the caller is not a member of the community.
   */
  async listForUser(
    workspaceId: string,
    userId: string,
    em?: EntityManager
  ): Promise<SealedStateRecordView[]> {
    const caller = userId.trim().toLowerCase();
    this.logger.debug(
      `[STATE] list workspace=${workspaceId.slice(0, 8)} user=${caller.slice(0, 8)}`
    );
    const member = await (em ? em.getRepository(ChannelMember) : this.members).findOne({
      where: { workspaceId, userId: caller },
    });
    if (!member) {
      this.logger.warn(
        `[STATE] list refused: ${caller.slice(0, 8)} is not a member of ${workspaceId.slice(0, 8)}`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    const rows = await (em ? em.getRepository(SealedStateRecord) : this.records).find({
      where: { workspaceId, status: 'current' },
    });
    const readable = await this.readableOnly(rows, caller, em);
    this.logger.debug(
      `[STATE] list workspace=${workspaceId.slice(0, 8)}: ${readable.length} of ${rows.length} record(s) readable`
    );
    return readable.map(toView);
  }

  /**
   * The scopes of the community whose record was ERASED with its minter and that hold no current
   * record since: counter only, for the salons and the community the caller may read. It tells a
   * device an empty scope is honestly empty (the heal may seal it) and not a row the server hides.
   * Reads on `em` when given, so it joins the snapshot of the records.
   */
  async listErasedForUser(
    workspaceId: string,
    userId: string,
    em?: EntityManager
  ): Promise<SealedStateTombstoneView[]> {
    const caller = userId.trim().toLowerCase();
    const member = await (em ? em.getRepository(ChannelMember) : this.members).findOne({
      where: { workspaceId, userId: caller },
    });
    if (!member) {
      this.logger.warn(
        `[STATE] erased scopes refused: ${caller.slice(0, 8)} is not a member of ${workspaceId.slice(0, 8)}`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    const repo = em ? em.getRepository(SealedStateRecord) : this.records;
    const erased = await repo.find({ where: { workspaceId, status: 'erased' } });
    // Which scopes hold a current record again: kind, channel and status only, never the ciphertext.
    const current = await repo.find({
      where: { workspaceId, status: 'current' },
      select: { kind: true, channelId: true, status: true },
    });
    const scopeKey = (r: SealedStateRecord) => `${r.kind}|${r.channelId ?? ''}`;
    const held = new Set(current.map(scopeKey));
    const tombstones = erased.filter((r) => !held.has(scopeKey(r)));
    const readable = await this.readableOnly(tombstones, caller, em);
    this.logger.debug(
      `[STATE] erased scopes workspace=${workspaceId.slice(0, 8)}: ${readable.length} served`
    );
    return readable.map((r) => ({
      kind: r.kind,
      channelId: r.channelId,
      counter: Number(r.counter),
    }));
  }

  /**
   * Of `sessionIds`, the ones that are the session of a CURRENT record the caller may read: what the
   * retention sweep must not call dead, since no message ever names a state session.
   */
  async liveStateSessions(userId: string, sessionIds: string[]): Promise<string[]> {
    if (sessionIds.length === 0) return [];
    const caller = userId.trim().toLowerCase();
    const memberships = await this.members.find({
      where: { userId: caller },
      select: { workspaceId: true },
    });
    if (memberships.length === 0) return [];
    const workspaceIds = [...new Set(memberships.map((m) => m.workspaceId))];
    const rows = await this.records.find({
      where: { sessionId: In(sessionIds), workspaceId: In(workspaceIds), status: 'current' },
    });
    const live = (await this.readableOnly(rows, caller)).map((r) => r.sessionId);
    this.logger.debug(
      `[STATE] live user=${caller.slice(0, 8)} asked=${sessionIds.length} live=${live.length}`
    );
    return live;
  }

  /**
   * Salon records are kept only for salons LISTED to the caller (a reader, or a manager of the
   * community: {@link channelIsListedFor}); the others are always readable.
   */
  private async readableOnly(
    rows: SealedStateRecord[],
    userId: string,
    em?: EntityManager
  ): Promise<SealedStateRecord[]> {
    const channels = em ? em.getRepository(Channel) : this.channels;
    const members = em ? em.getRepository(ChannelMember) : this.members;
    const rolesRepo = em ? em.getRepository(ChannelRole) : this.roles;
    const salonRows = rows.filter((r) => r.kind === 'salon' && r.channelId);
    const salonIds = [...new Set(salonRows.map((r) => r.channelId!))];
    const salons = salonIds.length ? await channels.find({ where: { id: In(salonIds) } }) : [];
    const byId = new Map(salons.map((c) => [c.id, c]));
    // Whether the caller manages each community involved, by the one rule the salon list uses.
    const workspaceIds = [...new Set(salonRows.map((r) => r.workspaceId))];
    const manages = new Set<string>();
    if (workspaceIds.length) {
      const mine = await members.find({ where: { userId, workspaceId: In(workspaceIds) } });
      const roles = await rolesRepo.find({ where: { workspaceId: In(workspaceIds) } });
      for (const m of mine) {
        const ofWorkspace = roles.filter((r) => r.workspaceId === m.workspaceId);
        if (rolesGrantManageWorkspace(m.roleIds, ofWorkspace)) manages.add(m.workspaceId);
      }
    }
    return rows.filter((row) => {
      if (row.kind !== 'salon') return true;
      const salon = row.channelId ? byId.get(row.channelId) : undefined;
      // A record whose salon is gone is served to nobody (and swept with the salon).
      return salon !== undefined && channelIsListedFor(salon, userId, manages.has(row.workspaceId));
    });
  }
}

function toView(row: SealedStateRecord): SealedStateRecordView {
  return {
    id: row.id,
    kind: row.kind,
    workspaceId: row.workspaceId,
    channelId: row.channelId,
    counter: Number(row.counter),
    sessionId: row.sessionId,
    minterUserId: row.minterUserId,
    basedOnPlainRev: Number(row.basedOnPlainRev),
    originHint: row.originHint,
    nonce: row.nonce.toString('base64'),
    ciphertext: row.ciphertext.toString('base64'),
    signature: row.signature.toString('base64'),
    updatedAt: row.updatedAt.toISOString(),
  };
}
