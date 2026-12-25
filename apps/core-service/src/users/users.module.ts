import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersService } from './users.service';
import { UserBlocksService } from './user-blocks.service';
import { AvatarService } from './avatar.service';
import { AvatarAccessDailyService } from './avatar-access-daily.service';
import { AvatarChoiceStore } from './avatar-choice.store';
import { AvatarChoiceController } from './avatar-choice.controller';
import { AvatarChoice } from './entities/avatar-choice.entity';
import { CanaquizCharacterRow } from './entities/canaquiz-character.entity';
import { CanaquizCharacterStore } from './canaquiz-character.store';
import { CanaquizCharacterController } from './canaquiz-character.controller';
import { UsersController } from './users.controller';
import { InternalCampusGridController } from './internal-campus-grid.controller';
import { User } from './entities/user.entity';
import { UserBlock } from './entities/user-block.entity';
import { ProfileChange } from './entities/profile-change.entity';
import { AdminFlagChange } from './entities/admin-flag-change.entity';
import { AccountSuspensionService } from './account-suspension.service';
import { SuspendedSocketsService } from './suspended-sockets.service';
import { ServiceHealthController } from './service-health.controller';
import { AccountSuspensionController } from './account-suspension.controller';
import { AccountSuspension } from './entities/account-suspension.entity';
import { ProfileEditService } from './profile-edit.service';
import { ProfileCorrectionService } from './profile-correction.service';
import { ProfileCorrectionRequest } from './entities/profile-correction-request.entity';
import { MiconnectEditorClient } from './miconnect-editor.client';
import { ReaderFeedPagesClient } from './reader-feed-pages.client';
import { AlumniMergeService } from './alumni-merge.service';
import { AlumniDuplicateQueue } from './alumni-duplicate-queue.service';
import { AlumniMergeSiteJobsService } from './alumni-merge-site-jobs.service';
import { AlumniMergeHookController } from './alumni-merge-hook.controller';
import { BioErasureController } from './bio-erasure.controller';
import { BioErasureService } from './bio-erasure.service';
import { BioErasureNoticeService } from './bio-erasure-notice.service';
import { BioErasureRetentionService } from './bio-erasure-retention.service';
import { MiconnectProfileSyncService } from './miconnect-profile-sync.service';
import { MiconnectAccountClient } from './miconnect-account.client';
import { AccountErasureModule } from '../account-erasure/account-erasure.module';
import { SessionsModule } from '../auth/sessions.module';
import { PlatformModule } from '../platform/platform.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      UserBlock,
      ProfileChange,
      AdminFlagChange,
      AccountSuspension,
      ProfileCorrectionRequest,
      AvatarChoice,
      CanaquizCharacterRow,
    ]),
    AccountErasureModule,
    SessionsModule,
    PlatformModule,
  ],
  providers: [
    UsersService,
    AccountSuspensionService,
    SuspendedSocketsService,
    AvatarService,
    AvatarAccessDailyService,
    AvatarChoiceStore,
    CanaquizCharacterStore,
    UserBlocksService,
    MiconnectEditorClient,
    ReaderFeedPagesClient,
    ProfileEditService,
    ProfileCorrectionService,
    AlumniMergeService,
    AlumniDuplicateQueue,
    AlumniMergeSiteJobsService,
    BioErasureService,
    BioErasureRetentionService,
    MiconnectProfileSyncService,
    MiconnectAccountClient,
    BioErasureNoticeService,
  ],
  controllers: [
    AvatarChoiceController,
    CanaquizCharacterController,
    UsersController,
    AccountSuspensionController,
    ServiceHealthController,
    AlumniMergeHookController,
    BioErasureController,
    InternalCampusGridController,
  ],
  exports: [
    UsersService,
    AccountSuspensionService,
    AvatarService,
    UserBlocksService,
    ProfileEditService,
  ],
})
export class UsersModule {}
