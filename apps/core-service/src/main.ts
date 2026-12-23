import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import * as bodyParser from 'body-parser';
import cookieParser from 'cookie-parser';
import { buildAllowedOrigins, corsOptions } from './cors-origins';
import { drainOnSigterm } from './drain-on-sigterm';
import { AvatarAccessDailyService } from './users/avatar-access-daily.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.use(cookieParser());

  // Allowed origins: every Tauri WebView origin (one per platform), the deployed frontend, and
  // what the estate lists in `ALLOW_ORIGIN` where it passes it (local and dev: the dev-server
  // pair). The list is exact and lives, with the predicate, in `cors-origins.ts`.
  const allowedOrigins = buildAllowedOrigins(process.env.FRONTEND_URL, process.env.ALLOW_ORIGIN);
  app.enableCors(corsOptions(allowedOrigins));

  // Increase payload limit to accommodate base64 background images for posters
  app.use(bodyParser.json({ limit: '15mb' }));
  app.use(bodyParser.urlencoded({ limit: '15mb', extended: true }));

  await app.listen(process.env.PORT ?? 3012);
  // A release retires this replica with SIGTERM once its successor is healthy; see the module.
  // The avatar tally owes the table its last interval: written once the last request is answered.
  drainOnSigterm(app.getHttpServer(), undefined, undefined, async () => {
    await app.get(AvatarAccessDailyService).flush();
  });
}
void bootstrap();
