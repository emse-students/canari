import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { assertReviewCohortConfigured } from './review-cohort';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import * as bodyParser from 'body-parser';
import { buildAllowedOrigins, corsOptions } from './cors-origins';
import { API_ANSWER_HEADER } from './utils/api-answer';
import { drainOnSigterm } from './drain-on-sigterm';
import { createUnpackJsonBody } from './packed-body';
import { PACKED_ROUTES } from './packed-routes';
import { finishWorkOwedBeforeExit } from './work-owed-before-exit';
import { PULL_CURSOR_HEADER, PULL_END_HEADER } from './utils/pull-cursor';

/**
 * THIS SERVICE CONNECTS NO KAFKA TRANSPORT, AND NEITHER DOES ANY OTHER - THERE IS NO BROKER.
 *
 * It used to call `connectMicroservice({ transport: Transport.KAFKA })`, and it has never had a
 * single `@MessagePattern` or `@EventPattern` handler. Nest's `ServerKafka` still created and
 * connected a producer for handler REPLIES, whose only send path is a reply to a handler that does
 * not exist - so it could never emit a record, and its creation printed the KafkaJS partitioner
 * warning on every boot. Measured on prod 2026-08-31: the broker held only `__consumer_offsets`,
 * and the sole consumer group was this service's own, subscribed to nothing.
 *
 * `KAFKAJS_NO_PARTITIONER_WARNING=1` would have hidden the line while leaving the producer; the
 * producer went instead, and the same day so did the broker - `chat-gateway`'s consumer was the
 * one remaining client and it subscribed to a topic no code has ever produced. Real-time fan-out
 * in this system is Redis pub/sub, which delivers to named recipients; see
 * `docs/wiki/services/chat-gateway.md`.
 */
async function bootstrap() {
  // A bad SERVICE_ACCOUNT_USER_ID entry stops the boot HERE, before anything is served
  // (review-cohort.ts): the review accounts are never left visible by a typo.
  new Logger('ReviewCohort').log(
    `[REVIEW_COHORT] ${assertReviewCohortConfigured()} review account(s)`
  );
  const app = await NestFactory.create(AppModule);

  app.use(bodyParser.json({ limit: '10mb' }));
  // A body packed as one text leaf to pass the edge WAF's 1000-leaf wall is unpacked here (packed-body.ts).
  app.use(createUnpackJsonBody(PACKED_ROUTES));

  app.setGlobalPrefix('api');

  // Allowed origins: every Tauri WebView origin (one per platform), the deployed frontend, and
  // what the estate lists in `ALLOW_ORIGIN` where it passes it (local and dev: the dev-server
  // pair). The list is exact and lives, with the predicate, in `cors-origins.ts`.
  const allowedOrigins = buildAllowedOrigins(process.env.FRONTEND_URL, process.env.ALLOW_ORIGIN);
  /**
   * `X-History-Head` exposed: without it the browser hides the header from the very clients that
   * need it most: the app runs cross-origin under Tauri, so a response header it cannot read would
   * silently disable the history walk's upper bound on mobile ONLY - the shape of failure that
   * compiles, deploys green, and is wrong.
   *
   * `X-Pull-Cursor` and `X-Pull-End` for the same reason: the pending pull's resume token, read by
   * the Tauri client across origins (without them it would fall back to the date form on mobile only).
   *
   * `Date` exposed for the same reason: a group row read's `Date` is the server's clock the rename
   * sweep bounds a re-send by (`GroupMeta.serverNow`, sealed-names.md), and a phone that cannot read
   * it never re-sends a pending rename.
   */
  app.enableCors(
    corsOptions(allowedOrigins, [
      'X-History-Head',
      PULL_CURSOR_HEADER,
      PULL_END_HEADER,
      'Date',
      API_ANSWER_HEADER,
    ])
  );

  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(process.env.PORT || 3010);
  // A release retires this replica with SIGTERM once its successor is healthy; see the module. The
  // join-ask announcements started after an answer are finished before the process leaves, then the
  // push delivery record they and every earlier send handed over (it says first what is pending).
  drainOnSigterm(app.getHttpServer(), undefined, undefined, finishWorkOwedBeforeExit);
}

void bootstrap().catch((err) => {
  console.error('Failed to bootstrap application:', err);
  process.exit(1);
});
