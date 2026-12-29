import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * THE SKIPPED-KEYPACKAGE REASON IS ONE CLOSED SET IN THREE PLACES: the Rust classification
 * (`SkippedKeyPackageReason::as_str`), the client union (`skippedKeyPackage.ts`) and the delivery
 * service's allowlist (`SKIPPED_KEY_PACKAGE_REASONS`). A reason missing from the server list makes
 * `POST .../skipped` answer 400 for the WHOLE report (invitations.controller), losing the lasting
 * signal of every device in it - which is how `conversation-kind-unsupported` was first left out.
 */
const root = join(import.meta.dirname, '..', '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

const rust = [...read('frontend/mls-core/src/lib.rs').matchAll(/Self::\w+ => "([a-z-]+)",/g)]
  .map((m) => m[1])
  .filter((name) => {
    // Only the arms of `SkippedKeyPackageReason::as_str`.
    const src = read('frontend/mls-core/src/lib.rs');
    const start = src.indexOf('impl SkippedKeyPackageReason');
    const arm = src.indexOf(`"${name}"`, start);
    return arm !== -1 && arm - start < 2500;
  });

const union = (() => {
  const src = read('frontend/src/lib/mls-client/skippedKeyPackage.ts');
  const body = src.slice(src.indexOf('export type SkippedKeyPackageReason'), src.indexOf('/** One KeyPackage'));
  return [...body.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
})();

const server = (() => {
  const src = read('apps/chat-delivery-service/src/utils/skipped-key-package-reason.ts');
  const body = src.slice(src.indexOf('SKIPPED_KEY_PACKAGE_REASONS = ['), src.indexOf('] as const'));
  return [...body.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
})();

describe('skipped KeyPackage reasons agree across Rust, the client union and the server allowlist', () => {
  test('the Rust table is read (guard against an empty parse)', () => {
    expect(rust.length).toBeGreaterThanOrEqual(11);
    expect(rust).toContain('conversation-kind-unsupported');
  });
  test('client union equals Rust', () => {
    expect([...union].sort()).toEqual([...rust].sort());
  });
  test('server allowlist equals Rust', () => {
    expect([...server].sort()).toEqual([...rust].sort());
  });
});
