import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * THE NATIVE CALL RING IS POSTED ONCE (2026-12-18).
 *
 * Android's RingtonePlayer stops the looping sound of a notification the moment the same id is
 * posted again: drawing the caller's photo by a second `notify` 20 ms after the first made the
 * phone ring for under a second (measured on a Mi 9T, calls-native-ring.md "The caller's photo"). The photo is
 * decided before the post (`RingPhoto`), so the ring path may call `notify` and build the
 * notification exactly once. A source scan, because nothing in the JVM tests can post a notification.
 */
const SERVICE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
);

/** The body of `showIncomingCallNotification`, up to the doc of the builder that follows it. */
function ringPathBody(): string {
  const src = readFileSync(resolve(SERVICE), 'utf8');
  const start = src.indexOf('internal fun showIncomingCallNotification(');
  const end = src.indexOf('private fun buildIncomingCallNotification(', start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

/** Code lines only: a comment may name the call it forbids. */
function code(body: string): string {
  return body
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
}

describe('the native ring path posts its notification once', () => {
  it('calls notify exactly once', () => {
    expect(code(ringPathBody()).match(/\.notify\(/g)?.length).toBe(1);
  });

  it('builds the notification exactly once', () => {
    expect(code(ringPathBody()).match(/buildIncomingCallNotification\(/g)?.length).toBe(1);
  });
});
