import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InternalController } from './internal.controller';
import { InternalFormsController } from './internal-forms.controller';
import { InternalInvitesController } from './internal-invites.controller';
import { InternalLegacyCotisationsController } from './internal-legacy-cotisations.controller';
import { InternalProfileNotificationsController } from './internal-profile-notifications.controller';
import { InternalAlumniDuplicatesController } from './internal-alumni-duplicates.controller';
import { InternalChannelReadController } from './internal-channel-read.controller';
import { InternalDistributionEntitlementController } from './internal-distribution-entitlement.controller';
import { InternalPaymentsController } from './internal-payments.controller';
import { InternalPresenceController } from './internal-presence.controller';
import { InternalModerationController } from './internal-moderation.controller';
import { InternalLydiaKeyController } from './internal-lydia-key.controller';
import { InternalLydiaCredentialsController } from './internal-lydia-credentials.controller';
import { InternalLydiaEnrolmentController } from './internal-lydia-enrolment.controller';
import { InternalLydiaCashiersController } from './internal-lydia-cashiers.controller';
import { PostsModule } from '../posts/posts.module';
import { AdminQueuesModule } from '../admin-queues/admin-queues.module';
import { FormsModule } from '../forms/forms.module';
import { AssociationsModule } from '../associations/associations.module';
import { ChannelsModule } from '../channels/channels.module';
import { UserTagModule } from '../users/user-tag.module';
import { Post } from '../posts/entities/post.entity';
import { ChannelMember } from '../channels/entities/channel-member.entity';
import { ChannelMessage } from '../channels/entities/channel-message.entity';
import { Association } from '../associations/entities/association.entity';
import { AssociationMember } from '../associations/entities/association-member.entity';
import { AssociationRoleHistory } from '../associations/entities/association-role-history.entity';
import { UserFollow } from '../follows/entities/user-follow.entity';
import { AssociationFollow } from '../follows/entities/association-follow.entity';
import { UserTag } from '../users/entities/user-tag.entity';
import { PurchaseRecord } from '../users/entities/purchase-record.entity';
import { UserModeration } from '../moderation/entities/user-moderation.entity';
import { ContentReport } from '../moderation/entities/content-report.entity';
import { InternalRetentionController } from './internal-retention.controller';
import { InternalMediaLimitController } from './internal-media-limit.controller';
import { RetentionBootNotice } from './retention-boot-notice';
import { UnclassifiedMediaPass } from './unclassified-media-pass.service';
import { MediaDeleteOutbox } from './media-delete-outbox';
import { UnclassifiedMediaPassController } from './unclassified-media-pass.controller';
import { MediaReclaimController } from './media-reclaim.controller';
import { HttpModule } from '@nestjs/axios';

/** Exposes internal endpoints for account deletion and form payment callbacks. */
@Module({
  imports: [
    HttpModule.register({ timeout: 120_000, maxRedirects: 0 }),
    FormsModule,
    AssociationsModule,
    ChannelsModule,
    UserTagModule,
    PostsModule,
    // A profile correction filed (core-service) is announced to the global admins.
    AdminQueuesModule,
    TypeOrmModule.forFeature([
      Post,
      ChannelMember,
      ChannelMessage,
      Association,
      AssociationMember,
      AssociationRoleHistory,
      UserFollow,
      AssociationFollow,
      UserTag,
      PurchaseRecord,
      UserModeration,
      ContentReport,
    ]),
  ],
  controllers: [
    InternalController,
    InternalFormsController,
    InternalInvitesController,
    InternalLegacyCotisationsController,
    InternalProfileNotificationsController,
    InternalAlumniDuplicatesController,
    InternalChannelReadController,
    InternalDistributionEntitlementController,
    InternalPresenceController,
    InternalModerationController,
    InternalLydiaKeyController,
    InternalLydiaCredentialsController,
    InternalLydiaEnrolmentController,
    InternalLydiaCashiersController,
    InternalPaymentsController,
    InternalRetentionController,
    InternalMediaLimitController,
    UnclassifiedMediaPassController,
    MediaReclaimController,
  ],
  providers: [RetentionBootNotice, UnclassifiedMediaPass, MediaDeleteOutbox],
})
export class InternalModule {}
