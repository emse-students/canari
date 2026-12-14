import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * THE HOUSE SOUNDS NO BENCH PHONE CAN BE MADE TO PLAY (docs/wiki/frontend/sounds.md, bucket T).
 *
 * Four kinds had no trigger on the bench: the pending-send ticks (`canari_sync`), the iPhone
 * new-device notice, the failed quick reply and the silent birthday or agenda notice. The decision
 * of each is held by a pure test where one exists (`PendingSyncTickTest.kt`,
 * `SocialSoundKindsTest.kt`, `push-payload.spec.ts`); this file holds the seams between that
 * decision and the notice that sounds - the native sources are only compiled by CI, so what stands
 * between "decided" and "posted with the house sound" is read from them.
 */
const here = dirname(fileURLToPath(import.meta.url));
const TAURI = resolve(here, '../../../src-tauri');
const read = (p: string) => readFileSync(resolve(TAURI, p), 'utf8');

const fcm = read('gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt');
const worker = read('gen/android/app/src/main/java/fr/emse/canari/OutboxRetryWorker.kt');
const pushMm = read('gen/apple/Sources/canari/canari_push.mm');

/** The body of one top-level-ish function, from its signature to the next blank-line-led member. */
function bodyAfter(source: string, signature: string, length = 2500): string {
  const at = source.indexOf(signature);
  expect(at, `${signature} introuvable`).toBeGreaterThan(-1);
  return source.slice(at, at + length);
}

describe('the pending-send ticks (canari_sync)', () => {
  it('no drain runs without a network: the worker waits on a connectivity constraint', () => {
    expect(worker).toMatch(
      /OneTimeWorkRequestBuilder<OutboxRetryWorker>\(\)[\s\S]{0,300}setRequiredNetworkType\(NetworkType\.CONNECTED\)/
    );
  });

  it('a drain asks for the tick only for an entry the server refused for good', () => {
    const drain = bodyAfter(fcm, 'internal fun drainOutbox(');
    expect(drain).toContain('val tells = OutboxRetry.tells(left)');
    expect(drain).toContain(
      'settleOutboxNudgeLocked(context, asked = tells, where = "drainOutboxBackground")'
    );
  });

  it('the tick is posted on the canari_sync channel, sounding unless a call holds the sound', () => {
    const post = bodyAfter(fcm, 'private fun postOutboxNudge(');
    expect(post).toContain('NotificationCompat.Builder(context, CHANNEL_SYNC)');
    expect(post).toContain('.setSilent(callHoldsSound())');
    // Posted from the one place that reads the mirror, and from nowhere else.
    const posts = fcm.match(/postOutboxNudge\(context, manager\)/g) ?? [];
    expect(posts).toHaveLength(1);
  });

  it('the worker asks for the tick when the device can send nothing (GIVE_UP)', () => {
    expect(worker).toContain(
      'CanariFirebaseMessagingService.showPendingSyncNotification(applicationContext)'
    );
  });
});

describe('the iPhone new-device notice', () => {
  const nse = read('gen/apple/canari_NSE/NotificationService.swift');
  const announce = bodyAfter(nse, 'private static func announceOwnDevicesAdded(', 4200);

  it('is raised only from a decrypt answer carrying ownDeviceAdded, never from a silent push', () => {
    expect(announce).toContain('dict["ownDeviceAdded"] as? [String], !keys.isEmpty');
    // The extension runs for an alert push only; its two callers are the decrypt and the catch-up.
    expect(
      nse.match(/announceOwnDevicesAdded\(json, ctx: ctx, source: "(decrypt|catchup)"\)/g)
    ).toHaveLength(2);
  });

  it('sounds with the house file, unless the app is in front or the key was already announced', () => {
    expect(announce).toContain('appInForegroundFile');
    expect(announce).toContain('guard !claimed.isEmpty');
    expect(announce).toContain(
      'content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.deviceSoundFile))'
    );
  });
});

describe('the failed quick reply (three descents)', () => {
  const tell = bodyAfter(pushMm, 'static void CanariTellQuickReplyOutcome(', 1400);

  it('a lost reply, a failed one out of front, and an unknown outcome all show the not-sent notice', () => {
    expect(tell).toMatch(/case CanariQuickReplyLost:\s+CanariShowQuickReplyNotSent\(\);/);
    expect(tell).toMatch(
      /case CanariQuickReplyFailed:\s+if \(!canari_ios_is_in_foreground\(\)\) \{\s+CanariShowQuickReplyNotSent\(\);/
    );
    expect(tell).toMatch(/default:[\s\S]{0,200}CanariShowQuickReplyNotSent\(\);/);
    // A sent reply says nothing.
    expect(tell).toMatch(/case CanariQuickReplySent:\s+return;/);
  });

  it('the not-sent notice is posted with the reply house sound', () => {
    expect(pushMm).toMatch(/kQuickReplyNotSentNotifId, nil, nil, NO, nil, 0, kCanariSoundReply\);/);
  });
});
