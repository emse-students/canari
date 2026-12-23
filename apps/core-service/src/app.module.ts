import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { HealthController } from './health.controller';
import { User } from './users/entities/user.entity';
import { UserBlock } from './users/entities/user-block.entity';
import { ProfileChange } from './users/entities/profile-change.entity';
import { PlatformConfigChange } from './platform/entities/platform-config-change.entity';
import { AdminFlagChange } from './users/entities/admin-flag-change.entity';
import { AccountSuspension } from './users/entities/account-suspension.entity';
import { BioErasure } from './users/entities/bio-erasure.entity';
import { AvatarChoice } from './users/entities/avatar-choice.entity';
import { CanaquizCharacterRow } from './users/entities/canaquiz-character.entity';
import { AlumniMerge } from './users/entities/alumni-merge.entity';
import { AlumniDuplicateFlag } from './users/entities/alumni-duplicate-flag.entity';
import { AlumniMergeSiteJob } from './users/entities/alumni-merge-site-job.entity';
import { ProfileCorrectionRequest } from './users/entities/profile-correction-request.entity';
import { AuthSession } from './auth/entities/auth-session.entity';
import { RestoreChallengeSpent, RestoreCredential } from './auth/restore/restore-credential.entity';
import { SessionPushEnding } from './auth/entities/session-push-ending.entity';
import { DeviceRevokedSession } from './auth/entities/device-revoked-session.entity';
import { PlatformConfig } from './platform/entities/platform-config.entity';
import { PlatformAnnouncement } from './platform/entities/platform-announcement.entity';
import { PlatformAnnouncementSeen } from './platform/entities/platform-announcement-seen.entity';
import { HelpSeen } from './platform/entities/help-seen.entity';
import { AvatarAccessDaily } from './users/entities/avatar-access-daily.entity';
import { AppLogSubmission } from './platform/entities/app-log-submission.entity';
import { AccountErasureJob } from './account-erasure/account-erasure-job.entity';
import { PaymentModule } from './payment/payment.module';
import { VersionModule } from './version/version.module';
import { ExternalModule } from './external/external.module';
import { InternalModule } from './internal/internal.module';
import { SkyModule } from './sky/sky.module';
import { typeormSynchronize } from './typeorm-synchronize';
import { PG_SESSION_OPTIONS } from './common/pg-session-options';
import { ROUTE_PARAMS_GUARD } from './common/route-params';

/** Root NestJS module - wires up TypeORM, config, auth, users, payments, and version. */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    // The anonymous restore routes (WP-RESTORE-1) are throttled per visitor; nothing else here is.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10 }]),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.get<string>('DB_HOST', 'postgres'),
        port: configService.get<number>('DB_PORT', 5432),
        username: configService.get<string>('DB_USERNAME', 'admin'),
        password: configService.getOrThrow<string>('DB_PASSWORD'),
        database: configService.get<string>('DB_DATABASE', 'auth_db'), // Changed from users_db to auth_db globally
        // EVERY ENTITY ANY MODULE ASKS FOR MUST BE LISTED HERE, and `TypeOrmModule.forFeature`
        // does not add one. `forFeature` only publishes the repository PROVIDER; the metadata comes
        // from this array, so an entity in one list and not the other compiles, deploys green, and
        // throws `EntityMetadataNotFoundError` on its first query. `UserBlock` shipped that way and
        // took the whole blocking feature down with it - see `entities-registered.spec.ts`, which
        // compares the two lists so the next omission is a failing test rather than a 500.
        entities: [
          User,
          UserBlock,
          ProfileChange,
          AdminFlagChange,
          AccountSuspension,
          PlatformConfigChange,
          BioErasure,
          AvatarChoice,
          CanaquizCharacterRow,
          ProfileCorrectionRequest,
          AlumniMerge,
          AlumniDuplicateFlag,
          AlumniMergeSiteJob,
          AuthSession,
          RestoreCredential,
          RestoreChallengeSpent,
          SessionPushEnding,
          DeviceRevokedSession,
          PlatformConfig,
          PlatformAnnouncement,
          PlatformAnnouncementSeen,
          HelpSeen,
          AvatarAccessDaily,
          AppLogSubmission,
          AccountErasureJob,
        ],
        synchronize: typeormSynchronize(),
        // The session zone is pinned: see `PG_SESSION_OPTIONS`.
        extra: { options: PG_SESSION_OPTIONS },
      }),
      inject: [ConfigService],
    }),
    UsersModule,
    AuthModule,
    PaymentModule,
    VersionModule,
    ExternalModule,
    InternalModule,
    SkyModule,
  ],
  controllers: [AppController, HealthController],
  providers: [AppService, ROUTE_PARAMS_GUARD],
})
export class AppModule {}
