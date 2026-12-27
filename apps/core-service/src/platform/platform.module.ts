import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PlatformConfig } from './entities/platform-config.entity';
import { PlatformConfigChange } from './entities/platform-config-change.entity';
import { PlatformAnnouncement } from './entities/platform-announcement.entity';
import { PlatformAnnouncementSeen } from './entities/platform-announcement-seen.entity';
import { HelpSeen } from './entities/help-seen.entity';
import { User } from '../users/entities/user.entity';
import { PlatformService } from './platform.service';
import { AnnouncementService } from './announcement.service';
import { PlatformAdminController } from './platform-admin.controller';
import { AnnouncementController } from './announcement.controller';
import { AuthSession } from '../auth/entities/auth-session.entity';
import { MiconnectReaderClient } from '../auth/handoff/miconnect-reader.client';
import { MigalleryAdmissionService } from './migallery-admission.service';
import { HelpSeenService } from './help-seen.service';
import { HelpSeenController } from './help-seen.controller';
import { LydiaContractService } from './lydia-contract.service';
import { LydiaFeeScheduleController } from './lydia-fee-schedule.controller';
import { AppLogSubmission } from './entities/app-log-submission.entity';
import { AppLogAdminController, AppLogSendController } from './app-log.controller';
import { ClientAnomalyController } from './client-anomaly.controller';
import { AppLogRetentionService, AppLogService } from './app-log.service';

/**
 * Platform-wide settings (maintenance mode, minimum client version), the admin announcement, and the
 * first-time helps an account has seen (the same "seen once per account" kind of state).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      PlatformConfig,
      PlatformConfigChange,
      PlatformAnnouncement,
      PlatformAnnouncementSeen,
      HelpSeen,
      AppLogSubmission,
      AuthSession,
      User,
    ]),
  ],
  controllers: [
    PlatformAdminController,
    AnnouncementController,
    HelpSeenController,
    LydiaFeeScheduleController,
    AppLogSendController,
    AppLogAdminController,
    ClientAnomalyController,
  ],
  providers: [
    PlatformService,
    AnnouncementService,
    HelpSeenService,
    MiconnectReaderClient,
    MigalleryAdmissionService,
    LydiaContractService,
    AppLogService,
    AppLogRetentionService,
  ],
  exports: [PlatformService, MiconnectReaderClient],
})
export class PlatformModule {}
