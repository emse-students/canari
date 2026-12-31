import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChannelsController } from './channels.controller';
import { CommunityNicknamesController } from './community-nicknames.controller';
import { CommunityJournalController } from './community-journal.controller';
import { CommunityJournalService } from './community-journal.service';
import { CommunityNicknamesService } from './community-nicknames.service';
import { ChatReelMediaClient } from './chat-reel-media.client';
import { ChannelService } from './channel.service';
import { ChannelRetentionScheduler } from './channel-retention.scheduler';
import { Channel } from './entities/channel.entity';
import { ChannelRole } from './entities/channel-role.entity';
import { ChannelMember } from './entities/channel-member.entity';
import { ChannelMessage } from './entities/channel-message.entity';
import { ChannelMessageFanout } from './entities/channel-message-fanout.entity';
import { Workspace } from './entities/workspace.entity';
import { WorkspaceInvite } from './entities/workspace-invite.entity';
import { DistributionDeparture } from './entities/distribution-departure.entity';
import { SealedStateRecord } from './entities/sealed-state-record.entity';
import { SealedNicknameRecord } from './entities/sealed-nickname-record.entity';
import { SealedNicknameWriterService } from './sealed-nickname-writer.service';
import { SealedStateService } from './sealed-state.service';
import { SealedStateWriterService } from './sealed-state-writer.service';
import { SealedStateSweepScheduler } from './sealed-state-sweep.scheduler';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      DistributionDeparture,
      Workspace,
      Channel,
      ChannelRole,
      ChannelMember,
      ChannelMessage,
      ChannelMessageFanout,
      WorkspaceInvite,
      SealedStateRecord,
      SealedNicknameRecord,
    ]),
    HttpModule,
  ],
  controllers: [ChannelsController, CommunityNicknamesController, CommunityJournalController],
  providers: [
    ChannelService,
    ChannelRetentionScheduler,
    ChatReelMediaClient,
    CommunityNicknamesService,
    CommunityJournalService,
    SealedStateService,
    SealedStateWriterService,
    SealedNicknameWriterService,
    SealedStateSweepScheduler,
  ],
  exports: [ChannelService],
})
export class ChannelsModule {}
