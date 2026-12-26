import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { assertReviewCohortConfigured } from './review-cohort';
import { assertTrendThresholdConfigured } from './posts/trend-threshold';
import { assertOwnSecretsConfigured } from './secrets/own-secrets';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import * as bodyParser from 'body-parser';
import { buildAllowedOrigins, corsOptions } from './cors-origins';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from './validation-pipe-options';
import { drainOnSigterm } from './drain-on-sigterm';
import { createUnpackJsonBody } from './packed-body';
import { PACKED_ROUTES } from './packed-routes';
import { ChannelService } from './channels/channel.service';
import { GalleryNoticesService } from './gallery-notices/gallery-notices.service';
import {
  assertDevFaultConfigured,
  devFaultEnabled,
  devFaultMiddleware,
} from './dev-fault/dev-fault-hold-departure';

async function bootstrap() {
  // A bad SERVICE_ACCOUNT_USER_ID entry stops the boot HERE, before anything is served
  // (review-cohort.ts): the review accounts are never left visible by a typo.
  new Logger('ReviewCohort').log(
    `[REVIEW_COHORT] ${assertReviewCohortConfigured()} review account(s)`
  );
  // A bad CAMPUS_TREND_THRESHOLD stops the boot HERE too (posts/trend-threshold.ts): a typo never
  // silently means the default. The effective value is logged, so what a reading ran under is known.
  new Logger('CampusTrend').log(`[TREND_THRESHOLD] ${assertTrendThresholdConfigured()}`);
  // The guest-token and VSS work secrets: a missing one stops the boot HERE, never a 500 at the
  // first guest join (secrets/own-secrets.ts).
  assertOwnSecretsConfigured(process.env);
  // The dev-only hold-departure seam: refuses to boot when named on any estate but dev's.
  assertDevFaultConfigured(process.env);
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');

  // Allowed origins: every Tauri WebView origin (one per platform), the deployed frontend, and
  // what the estate lists in `ALLOW_ORIGIN` where it passes it (local and dev: the dev-server
  // pair). The list is exact and lives, with the predicate, in `cors-origins.ts`.
  const allowedOrigins = buildAllowedOrigins(process.env.FRONTEND_URL, process.env.ALLOW_ORIGIN);
  /**
   * The phone apps read Canari's API through the WebView's own `fetch` (`fetchRouting.ts`), so
   * they are a cross-origin client: a response header the browser does not expose is `null` to
   * them. The XLSX exports name their file in `Content-Disposition` (`downloadXlsxFromApi`).
   */
  app.enableCors(corsOptions(allowedOrigins, ['Content-Disposition']));

  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));

  app.use(bodyParser.json({ limit: '15mb' }));
  // A body the client packed as one text leaf to pass the edge WAF's 1000-leaf wall is unpacked here,
  // before any validation (packed-body.ts).
  app.use(createUnpackJsonBody(PACKED_ROUTES));
  app.use(bodyParser.urlencoded({ limit: '15mb', extended: true }));
  // The dev-only hold-departure seam, registered only on the dev estate and AFTER the parsers, so it
  // sees the same request the controllers do (dev-fault/dev-fault-hold-departure.ts).
  if (devFaultEnabled(process.env)) {
    app.use(devFaultMiddleware);
  }

  await app.listen(Number(process.env.PORT || 3014));
  // A release retires this replica with SIGTERM once its successor is healthy; see the module.
  // The salon fan-outs run after their answer: the exit waits for them (ChannelService.settleFanouts).
  // The gallery notice's pushes run after its answer too (GalleryNoticesService.settle).
  drainOnSigterm(app.getHttpServer(), undefined, process, async () => {
    await app.get(ChannelService, { strict: false }).settleFanouts();
    await app.get(GalleryNoticesService, { strict: false }).settle();
  });
}

void bootstrap().catch((err) => {
  console.error('Failed to bootstrap social-service:', err);
  process.exit(1);
});
