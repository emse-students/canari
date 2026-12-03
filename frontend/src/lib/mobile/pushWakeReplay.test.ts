import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * A HELD WAKE'S REPLAY (2026-12-03, review of #4398): the Android code that holds a wake-up push whose
 * fetch never reached the server and replays it once an event says the network may be back
 * (docs/wiki/frontend/mobile.md, "A wake-up push the network refused is held too"). The arithmetic is
 * JVM-tested (`HeldFramesTest`, `WakeLineShadeTest`); what only the service's TEXT can show - which
 * function the replay goes through, on which thread, in which order - is read here, since Kotlin is
 * compiled only by its own toolchain.
 */
const tauri = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src-tauri');
const read = (path: string) => readFileSync(join(tauri, path), 'utf8');
const SERVICE = 'gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt';
const WORKER = 'gen/android/app/src/main/java/fr/emse/canari/HeldFrameWorker.kt';
const APP = 'gen/android/app/src/main/java/fr/emse/canari/CanariApplication.kt';

/** The body of the Kotlin function [name], up to the next member at the same indentation. */
function body(source: string, name: string): string {
  const start = source.indexOf(`fun ${name}(`);
  expect(start, `fun ${name} exists`).toBeGreaterThan(0);
  const rest = source.slice(start);
  const end = rest.search(/\n {4}(\/\*\*|private |internal |override |fun )/);
  return end < 0 ? rest : rest.slice(0, end);
}

describe("a held wake's replay", () => {
  const service = read(SERVICE);

  it('NEVER re-enters the live dispatcher: a frame already read posts nothing (MUST-FIX 1)', () => {
    const replay = body(service, 'replayWakeFrameOnLane');
    expect(replay).not.toContain('dispatchPush(');
    expect(replay).toContain('replayDecryptOnLane(');
    // The shared decrypt ends a refusal for good at CONSUMED, before any presentation.
    const decrypt = body(service, 'replayDecryptOnLane');
    expect(decrypt).toMatch(/is PushDecrypt\.RefusedForGood -> HeldFrames\.Replay\.CONSUMED\n/);
    expect(decrypt).toMatch(/is PushDecrypt\.Refused -> HeldFrames\.Replay\.NOT_READABLE\n/);
    // presentFrame is reached only for a message and for key material - never for a refusal.
    expect(decrypt.match(/presentFrame\(/g)).toHaveLength(2);
    // The held frame's replay is the same function: one copy.
    expect(body(service, 'replayHeldFrameOnLane')).toContain('replayDecryptOnLane(');
  });

  it('fetches OFF the lane through the arrival itself, and hands the frame over in its turn (SHOULD 2)', () => {
    const rearrive = body(service, 'rearriveHeldWakes');
    expect(rearrive).toContain('arriveWake(held.frameKey');
    const arrive = body(service, 'arriveWake');
    expect(arrive).toContain('val ticket = WAKE_ORDER.arrive(');
    expect(arrive).toContain('WAKE_FETCH_POOL.execute');
    // The lane work is queued from inside the release, so it enters at the wake's place.
    expect(body(service, 'onHeldWakeFetched')).toContain(
      'runSerializedWithWakeLock("held_wake_replay")'
    );
    // The live push re-arrives the held wakes BEFORE it takes its own ticket.
    const received = body(service, 'onMessageReceived');
    expect(received.indexOf('rearriveHeldWakes("push")')).toBeGreaterThan(0);
    expect(received.indexOf('rearriveHeldWakes("push")')).toBeLessThan(
      received.indexOf('onWakePush(data)')
    );
    expect(received.indexOf('rearriveHeldWakes("push")')).toBeLessThan(
      received.indexOf('dispatchPush(data)')
    );
  });

  it('says each replay once, its fetch failure lines being debug in a replay (SHOULD 3)', () => {
    const fetch = body(service, 'fetchWakeFrame');
    for (const line of ['no response (phase=', 'cannot open the connection', 'unreadable body']) {
      expect(fetch).toMatch(
        new RegExp(
          `if \\(replay\\) Log\\.d\\(TAG, "\\[PUSH_WAKE\\] ${line.replace(/[()[\]]/g, '\\$&')}`
        )
      );
    }
    expect(body(service, 'finishHeldWake')).toContain('HeldFrames.wakeLevel(replay)');
  });

  it('posts and withdraws the not-loaded line only through the locked shade (SHOULD 4)', () => {
    // One call of the drawing function, and it is the shade's post.
    expect(service.match(/showWakeUnavailableNotification\(/g)).toHaveLength(2); // the definition and the shade
    expect(service).toContain(
      'override fun post(lineId: Long) = showWakeUnavailableNotification(mentionsOnly, lineId)'
    );
    // The withdrawal and the settle are one locked step.
    expect(body(service, 'finishHeldWake')).toMatch(
      /synchronized\(HeldStore\.LOCK\) \{\s*wakeLineShade\(mentionsOnly = true\)\.withdrawIf\(/
    );
    // The store's lock is the shade's: the worker has no lock of its own.
    expect(read(WORKER)).not.toMatch(/STORE_LOCK/);
  });

  it('a process start hands every held frame back to its job (SHOULD 5)', () => {
    expect(read(APP)).toContain('HeldFrameWorker.resumeAtStart(this)');
    expect(body(read(WORKER), 'resumeAtStart')).toContain('enqueue(context, it)');
  });

  it('a live copy of a held wake draws it once: deferred while the replay runs, the held copy settled otherwise', () => {
    const fetched = body(service, 'onWakeFetched');
    expect(fetched.indexOf('HELD_WAKES_IN_FLIGHT.containsKey(queuedMessageId)')).toBeLessThan(
      fetched.indexOf('dispatchPush(outcome.fields)')
    );
    expect(fetched.indexOf('supersedeHeldWake(queuedMessageId)')).toBeLessThan(
      fetched.indexOf('dispatchPush(outcome.fields)')
    );
    expect(body(service, 'replayWakeFrameOnLane')).toContain(
      'if (!stillHeld) return HeldFrames.Replay.GONE'
    );
  });
});
