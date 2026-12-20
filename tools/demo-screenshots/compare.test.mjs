import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// sharp is the frontend's dependency: a job that has not installed the frontend cannot run this one.
const SHARP = resolve(import.meta.dir, '../../frontend/node_modules/sharp');
const have = existsSync(SHARP);
if (!have) console.log('compare.test: frontend dependencies not installed, the pixel test is skipped');
const sharp = have ? (await import(SHARP)).default : null;
const { compareDirs } = have ? await import('./compare.mjs') : {};

const root = mkdtempSync(join(tmpdir(), 'demo-shots-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A 4x4 PNG whose first pixel has the given red value. */
async function png(dir, name, red) {
  mkdirSync(dir, { recursive: true });
  const raw = Buffer.alloc(4 * 4 * 3, 7);
  raw[0] = red;
  writeFileSync(join(dir, name), await sharp(raw, { raw: { width: 4, height: 4, channels: 3 } }).png().toBuffer());
}

describe('the pixel comparison has no tolerance', () => {
  test.skipIf(!have)('identical pictures are identical, a one-value change in one pixel is a difference', async () => {
    await png(join(root, 'a'), 'same.png', 7);
    await png(join(root, 'b'), 'same.png', 7);
    await png(join(root, 'a'), 'near.png', 7);
    await png(join(root, 'b'), 'near.png', 8);
    await png(join(root, 'a'), 'only-before.png', 7);
    const report = await compareDirs(join(root, 'a'), join(root, 'b'));
    expect(report.identical).toBe(1);
    expect(report.differing).toEqual(['near.png']);
    expect(report.missing).toEqual(['only-before.png']);
  });
});
