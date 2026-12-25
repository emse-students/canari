import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { ChannelsModule } from './channels/channels.module';
import { PostsModule } from './posts/posts.module';
import { FormsModule } from './forms/forms.module';
import { AssociationsModule } from './associations/associations.module';
import { FollowsModule } from './follows/follows.module';
import { FollowRequestsModule } from './follows/follow-requests.module';
import { UserTagModule } from './users/user-tag.module';
import { PurchaseRecordModule } from './users/purchase-record.module';
import { ModerationModule } from './moderation/moderation.module';
import { InternalModule } from './internal/internal.module';
import { PublicModule } from './public/public.module';
import { GridModule } from './grid/grid.module';
import { RedisModule } from './common/redis';
import { AdminQueueSignalModule } from './admin-queues/admin-queue-signal.service';
import { LiveListSignalModule } from './lives/live-list-signal';
import { createDataSource } from './common/synchronize-prerequisites';
import { PG_SESSION_OPTIONS } from './common/pg-session-options';
import { CanaquizModule } from './canaquiz/canaquiz.module';
import { MinesweeperModule } from './minesweeper/minesweeper.module';
import { CoorganisationModule } from './coorganisation/coorganisation.module';
import { BookingsModule } from './bookings/bookings.module';
import { LivesModule } from './lives/lives.module';
import { UsageModule } from './usage/usage.module';
import { BirthdaysModule } from './birthdays/birthdays.module';
import { TimetableModule } from './timetable/timetable.module';
import { VssModule } from './vss/vss.module';
import { GalleryNoticesModule } from './gallery-notices/gallery-notices.module';
import { HealthController } from './health.controller';
import { typeormSynchronize } from './typeorm-synchronize';
import { ROUTE_PARAMS_GUARD } from './common/route-params';

/** Root NestJS module - wires up TypeORM, config, Redis, and all social feature modules. */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    // Guards the public Cercle cotisant-status check (`PublicController`) against API-key brute-forcing.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 20 }]),
    RedisModule,
    GridModule,
    UsageModule,
    AdminQueueSignalModule,
    LiveListSignalModule,
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        username: process.env.DB_USERNAME || 'postgres',
        password: (() => {
          const v = process.env.DB_PASSWORD;
          if (!v) throw new Error('DB_PASSWORD is required');
          return v;
        })(),
        database: process.env.DB_DATABASE || 'canari_social',
        url: process.env.DATABASE_URL,
        autoLoadEntities: true,
        synchronize: typeormSynchronize(),
        // node-postgres waits FOREVER for a free pool connection by default (0). A request that
        // cannot get one in 10 s fails alone, instead of the whole service hanging for good once
        // the pool (10) is held by transactions each waiting for a second connection
        // (docs/wiki/cotisations-checkout-and-closing.md, "One lock per buyer per association").
        // `options`: the session settings of every connection (`PG_SESSION_OPTIONS` says why).
        extra: { connectionTimeoutMillis: 10_000, options: PG_SESSION_OPTIONS },
      }),
      // Creates the extensions an entity's DDL needs before `synchronize` runs (btree_gist for
      // the bookings exclusion); production, unsynchronised, gets them from migration 087.
      dataSourceFactory: (options) => createDataSource(options!),
    }),
    ChannelsModule,
    PostsModule,
    FormsModule,
    AssociationsModule,
    FollowsModule,
    FollowRequestsModule,
    UserTagModule,
    PurchaseRecordModule,
    ModerationModule,
    InternalModule,
    PublicModule,
    GalleryNoticesModule,
    CanaquizModule,
    MinesweeperModule,
    // Event co-organisation by proposal (D39): registers the `coorganise` kind and the event port.
    CoorganisationModule,
    // Bookings of rooms and slots (docs/wiki/bookings-chantier.md); WP-B1: the data model only.
    BookingsModule,
    // Lives (docs/wiki/services/lives.md), every route behind LIVE_ENABLED: WP-L2 and WP-L3.
    LivesModule,
    // Birthdays on profiles (docs/wiki/birthdays.md): the date, its visibility, the ring, the notice.
    BirthdaysModule,
    TimetableModule,
    // The VSS reporting scheme (docs/wiki/vss-reporting.md), every route behind VSS_ENABLED.
    VssModule,
  ],
  controllers: [HealthController],
  // The one global guard: it validates declared path parameters before any other guard runs.
  providers: [ROUTE_PARAMS_GUARD],
})
export class AppModule {}
