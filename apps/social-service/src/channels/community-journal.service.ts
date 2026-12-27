import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { readCommunityJournal, type CommunityJournalRow } from '../moderation/moderation-journal';
import { NOT_A_COMMUNITY_MEMBER, communityRefusal } from './community-refusals';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { memberCanModerate } from './moderation-grant';

/** The refusal code of a journal read by a member who does not moderate the community. */
export const JOURNAL_REQUIRES_MODERATION = 'JOURNAL_REQUIRES_MODERATION';

/**
 * THE COMMUNITY'S OWN MODERATION JOURNAL (owner, 2026-12-26): what its moderators did to its members
 * and messages, read by the community's CURRENT moderators only. The grant is re-read from the role
 * rows at every request (`memberCanModerate`), so a moderator who loses the role loses the journal at
 * once - even for the lines of his own acts. Communities are autonomous and linked to no association:
 * no platform admin and no BDE reads it here.
 */
@Injectable()
export class CommunityJournalService {
  private readonly logger = new Logger(CommunityJournalService.name);

  constructor(
    @InjectRepository(ChannelMember) private readonly memberRepo: Repository<ChannelMember>,
    @InjectRepository(ChannelRole) private readonly roleRepo: Repository<ChannelRole>
  ) {}

  /**
   * One page of the journal of `workspaceId`, newest first, for `viewerId`.
   * 403 `NOT_A_COMMUNITY_MEMBER` for a stranger, 403 `JOURNAL_REQUIRES_MODERATION` for a member who
   * does not (or no longer) holds the moderation grant.
   */
  async list(
    workspaceId: string,
    viewerId: string,
    page: { limit: number; offset: number }
  ): Promise<CommunityJournalRow[]> {
    const viewer = viewerId.trim().toLowerCase();
    this.logger.debug(
      `[JOURNAL] community ${workspaceId.slice(0, 8)} read by ${viewer.slice(0, 8)}`
    );
    const member = await this.memberRepo.findOne({ where: { workspaceId, userId: viewer } });
    if (!member) {
      this.logger.warn(
        `[JOURNAL] refused community=${workspaceId.slice(0, 8)} user=${viewer.slice(0, 8)}: not a member`
      );
      throw new ForbiddenException(
        communityRefusal(NOT_A_COMMUNITY_MEMBER, 'Not a member of this workspace')
      );
    }
    if (!(await memberCanModerate(this.roleRepo, member))) {
      this.logger.warn(
        `[JOURNAL] refused community=${workspaceId.slice(0, 8)} user=${viewer.slice(0, 8)}: no moderation grant`
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: JOURNAL_REQUIRES_MODERATION,
        message: 'Only a moderator reads the moderation journal',
      });
    }
    return readCommunityJournal(this.memberRepo.manager, workspaceId, page);
  }
}
