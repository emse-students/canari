import type { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { channelIsListedFor, rolesGrantManageWorkspace } from './channel.service';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { Channel } from './entities/channel.entity';
import type { SealedStateKind } from './entities/sealed-state-record.entity';

/** The frame published when a sealed state record is written (confirmed). Ids only. */
export const STATE_WRITTEN_EVENT = 'workspace.state.written';

/**
 * WHO IS TOLD A STATE RECORD CHANGED, as a pure decision over rows already read: exactly the
 * audience the record is SERVED to (`SealedStateService.readableOnly`), never wider.
 *  - a community's or its roles' record: every member of the community;
 *  - a salon's record: whoever the salon list shows the salon to ({@link channelIsListedFor}: a
 *    reader, or a community manager), so a private salon's record never announces itself to a member
 *    who could not read it. A salon that is gone has no audience.
 */
export function stateRecordAudience(
  kind: SealedStateKind,
  members: ReadonlyArray<Pick<ChannelMember, 'userId' | 'roleIds'>>,
  roles: ReadonlyArray<Pick<ChannelRole, 'id' | 'permissions'>>,
  salon: Pick<Channel, 'isPrivate' | 'allowedUsers'> | null
): string[] {
  if (kind !== 'salon') return members.map((m) => m.userId);
  if (!salon) return [];
  return members
    .filter((m) => channelIsListedFor(salon, m.userId, rolesGrantManageWorkspace(m.roleIds, roles)))
    .map((m) => m.userId);
}

/**
 * Reads what {@link stateRecordAudience} needs and returns the audience. A salon record's roles are
 * only loaded when the salon is private (a public salon is listed to every member).
 */
export async function loadStateRecordAudience(
  em: EntityManager,
  workspaceId: string,
  kind: SealedStateKind,
  channelId: string | null
): Promise<string[]> {
  const members = await em.getRepository(ChannelMember).find({ where: { workspaceId } });
  if (kind !== 'salon') return stateRecordAudience(kind, members, [], null);
  const salon = channelId
    ? await em.getRepository(Channel).findOne({ where: { id: channelId, workspaceId } })
    : null;
  const roles =
    salon?.isPrivate === true
      ? await em.getRepository(ChannelRole).find({ where: { workspaceId } })
      : [];
  return stateRecordAudience(kind, members, roles, salon);
}

/** The publisher the writer needs: the one method of `RedisService` it calls. */
export interface StateEventPublisher {
  publishChannelEvent(
    eventType: string,
    data: Record<string, unknown>,
    userIds: string[]
  ): Promise<boolean>;
}

/** What an announcement did, so the caller and the log say the truth. */
export type AnnounceOutcome = 'nobody' | 'published' | 'failed';

/**
 * Announces that a state record was written, to the record's audience and with IDS ONLY (the
 * community, the kind, the salon): the name is never on the wire, a device re-reads its own opened
 * records on it. ALWAYS ON since the floor reached 1.12.4 (every supported build routes the
 * frame; the switch is gone, docs/wiki/legacy-compatibility.md). BEST EFFORT after the commit: a failure
 * (the audience read, or a publish `RedisService` reports as not sent) is logged and never reaches
 * the writer, the record is already current and the next listing names it anyway - which is also
 * what a crash between the commit and the publish leaves.
 *
 * @returns what happened, the one source of the log line saying so
 */
export async function announceStateRecordWritten(
  logger: Logger,
  redis: StateEventPublisher,
  em: EntityManager,
  workspaceId: string,
  kind: SealedStateKind,
  channelId: string | null
): Promise<AnnounceOutcome> {
  const where = `workspace=${workspaceId.slice(0, 8)} kind=${kind}`;
  logger.debug(`[STATE] announce written ${where} salon=${channelId?.slice(0, 8) ?? 'none'}`);
  try {
    const audience = await loadStateRecordAudience(em, workspaceId, kind, channelId);
    if (audience.length === 0) {
      logger.warn(`[STATE] announce written: nobody to tell ${where}`);
      return 'nobody';
    }
    const sent = await redis.publishChannelEvent(
      STATE_WRITTEN_EVENT,
      { workspaceId, kind, ...(channelId ? { channelId } : {}) },
      audience
    );
    if (!sent) {
      logger.warn(
        `[STATE] announce written NOT SENT ${where}: the publish failed, peers converge at their next listing`
      );
      return 'failed';
    }
    logger.log(`[STATE] announced ${where} to ${audience.length} member(s)`);
    return 'published';
  } catch (e) {
    logger.warn(`[STATE] announce written FAILED ${where}: ${String(e)}`);
    return 'failed';
  }
}

/**
 * Announces that a member's sealed NICKNAME record was written (N4 preparation, 2027-01-01): the
 * same frame as a names record with `kind: 'nickname'` and the member's id, IDS ONLY (never the
 * text, a counter or a ciphertext). The audience is every member of the community, exactly who the
 * list serves a nickname to. Called only after the confirm committed, which only happens while
 * `SEALED_NICKNAME_WRITER_ENABLED` is on; BEST EFFORT like {@link announceStateRecordWritten}: a
 * failure is logged and never reaches the writer, the record is current and the next list names it.
 *
 * @returns what happened, the one source of the log line saying so
 */
export async function announceNicknameRecordWritten(
  logger: Logger,
  redis: StateEventPublisher,
  em: EntityManager,
  workspaceId: string,
  memberId: string
): Promise<AnnounceOutcome> {
  const where = `workspace=${workspaceId.slice(0, 8)} member=${memberId.slice(0, 8)}`;
  logger.debug(`[NICKNAME-STATE] announce written ${where}`);
  try {
    const audience = await loadStateRecordAudience(em, workspaceId, 'community', null);
    if (audience.length === 0) {
      logger.warn(`[NICKNAME-STATE] announce written: nobody to tell ${where}`);
      return 'nobody';
    }
    const sent = await redis.publishChannelEvent(
      STATE_WRITTEN_EVENT,
      { workspaceId, kind: 'nickname', memberId },
      audience
    );
    if (!sent) {
      logger.warn(
        `[NICKNAME-STATE] announce written NOT SENT ${where}: the publish failed, peers converge at their next list`
      );
      return 'failed';
    }
    logger.log(`[NICKNAME-STATE] announced ${where} to ${audience.length} member(s)`);
    return 'published';
  } catch (e) {
    logger.warn(`[NICKNAME-STATE] announce written FAILED ${where}: ${String(e)}`);
    return 'failed';
  }
}
