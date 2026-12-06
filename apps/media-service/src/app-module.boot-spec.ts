import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { MEDIA_INDEX } from './media/media.service';
import type { MediaIndex } from './media/media-index';

/**
 * THE ONLY TEST IN THIS REPOSITORY THAT CONSTRUCTS THE REAL APPLICATION.
 *
 * `src/framework-boot.spec.ts` proves the HTTP framework packages cohere, but it boots a probe
 * module that imports nothing else, so every DYNAMIC module - `TypeOrmModule.forRoot`,
 * `ConfigModule.forRoot`, `ThrottlerModule`, `ScheduleModule` - is covered there only by the peer
 * range it declares. A major that keeps its peer range honest and changes what happens INSIDE one
 * of them passes that gate untouched. This one instantiates the actual `AppModule`: every provider
 * is resolved, every entity's metadata is built, the schema is synchronised against a real
 * Postgres, and a request travels the real router to a real controller.
 *
 * WHY THE ORDINARY SUITE DOES NOT RUN IT, AND WHY IT IS STILL RUN. This file needs a Postgres, a
 * Redis and an S3 endpoint that a developer typing `bun run test` does not have, so it must stay
 * out of that suite - but a test guarded by a skip is a test nobody executes, which this repository
 * already has a durable rule about, and a scaffold that read as coverage and never ran was deleted
 * from here on the same day. So it is excluded by NAME rather than by a condition: the unit config's
 * `testRegex` is `.*\.spec\.ts$`, which needs a literal dot before `spec` and therefore does not
 * match `.boot-spec.ts`, while `jest-boot.json` matches nothing else. It runs, always, in exactly
 * one place: the `boot-nest-apps` job in `ci.yml`, which brings the infrastructure with it.
 *
 * It sits in `src/` because `tsconfig.json` sets `rootDir: ./src` and anything outside is a compile
 * error, and it stays out of `dist/` because `tsconfig.build.json` excludes every file whose name
 * ends in `spec.ts` (the glob is not written out here: it contains the two characters that close a
 * block comment) - a file
 * that social-service and media-service did not have until this was added, which is why they had
 * been shipping 111 and 9 compiled test artefacts into their production images.
 *
 * WHAT IT WRITES: media-service has no TypeORM, but since slice 1 of the move to Postgres (owner,
 * 2026-12-05) it holds its index there through `pg`: with `TYPEORM_SYNCHRONIZE=1` the boot applies
 * this service's own migration files (`src/migrations`, schema-only, idempotent) to the disposable
 * database, as the local estate does. It also reaches the S3 endpoint the `boot-nest-apps` job starts
 * for it, a throwaway like every service container in CI.
 */
describe('the real AppModule boots', () => {
  it('constructs every module, answers on its health route, and shuts down', async () => {
    // `['error', 'warn']` rather than `false`: silent on a boot that works, and loud on one that
    // does not. `false` was the first draft and it made a failure undiagnosable - Nest swallows the
    // cause into its own logger, so the test reported only that `create` threw.
    const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
    app.setGlobalPrefix('api');

    try {
      // Port 0 lets the OS choose - nothing here may depend on a port being free.
      await app.listen(0, '127.0.0.1');

      const { port } = app.getHttpServer().address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);

      expect(response.status).toBe(200);

      // THE QUERY GATE: a section round-trips through the tables the boot just applied - the write,
      // the lock, and the read of another writer's rows (none here) in one transaction.
      const index = app.get<MediaIndex<{ probe: true }>>(MEDIA_INDEX);
      const probe = '00000000-0000-4000-8000-000000000b00';
      await index.section(() => {
        index.items[probe] = { probe: true };
      });
      expect(await index.section(() => index.items[probe])).toEqual({ probe: true });
      // And the upload ledger (migration 002): a row written by one section, read back by the next
      // under this boot's liveness lock, released by a third.
      const owner = 'a'.repeat(64);
      const ledger = { ledger: true } as const;
      const held = await index.section(
        () => index.reserve('upload-in-flight', owner, 0, null),
        ledger
      );
      expect(
        await index.section(
          () => index.ledgerRows('upload-in-flight', owner).map((r) => r.id),
          ledger
        )
      ).toEqual([held.id]);
      held.release();
      await index.flushSnapshots();
      expect(
        await index.section(() => index.ledgerRows('upload-in-flight', owner), ledger)
      ).toEqual([]);
    } finally {
      // Closing matters as much as opening: it is what proves the module's own shutdown hooks run,
      // and a leaked handle here is a leaked handle in production.
      await app.close();
    }
    // Generous, because this boot connects to Postgres and synchronises a schema. It is a ceiling
    // on a hang, not a wait anybody expects to use.
  }, 120_000);

  it('still has no ORM: its query gate is the section above, not an entity walk', () => {
    // ITS THREE SIBLINGS RUN A REAL `find` THROUGH EVERY REGISTERED ENTITY HERE, and this service
    // does not, for one reason: it declares no `typeorm` and holds no entity - its two tables are
    // read and written through `pg` by `media-index-postgres.ts`, and the boot above round-trips them.
    // ASSERTED rather than left as a comment: the day someone gives media-service an ORM, this fails
    // and names the gate that has to come with it.
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };

    expect(manifest.dependencies?.typeorm).toBeUndefined();
    expect(manifest.dependencies?.pg).toBeDefined();
  });
});
