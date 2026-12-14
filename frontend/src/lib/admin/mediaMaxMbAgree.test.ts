import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MEDIA_MAX_MB_BOUNDS } from './mediaMaxMb';

/**
 * THE UPLOAD CEILING'S BOUNDS ARE SPELLED IN FIVE PLACES AND MUST AGREE (the reasoning of
 * `livesModesAgree.test.ts`): the SQL CHECK of migration 049 decides what the column may hold,
 * core's `MEDIA_MAX_MB` what the admin route accepts, social's bounds what the relay trusts,
 * media's hard maximum what multer is armed with, and this client's what the form offers. A drift
 * would accept a value another layer refuses (the relay answering 503 for every upload), or
 * refuse one the column allows. Read as TEXT, since four copies live in other packages.
 */
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

const { min, max } = MEDIA_MAX_MB_BOUNDS;

describe('the five copies of the upload ceiling bounds', () => {
  it('the SQL CHECK of migration 049, and its default of 200', () => {
    const sql = read('apps/core-service/src/migrations/049_platform_config_media_max_mb.sql');
    expect(sql).toContain(`CHECK (media_max_mb BETWEEN ${min} AND ${max})`);
    expect(sql).toMatch(/media_max_mb INTEGER NOT NULL DEFAULT 200/);
  });

  it("core's MEDIA_MAX_MB", () => {
    const src = read('apps/core-service/src/platform/entities/platform-config.entity.ts');
    expect(src).toContain(`export const MEDIA_MAX_MB = { min: ${min}, max: ${max}, default: 200 }`);
  });

  it("social's MEDIA_MAX_MB_BOUNDS", () => {
    const src = read('apps/social-service/src/common/media-limit.ts');
    expect(src).toContain(`export const MEDIA_MAX_MB_BOUNDS = { min: ${min}, max: ${max} }`);
  });

  it("media-service's hard maximum is the upper bound", () => {
    const src = read('apps/media-service/src/media/media-limit.ts');
    expect(src).toContain(`export const MEDIA_MAX_MB_HARD = ${max};`);
  });
});
