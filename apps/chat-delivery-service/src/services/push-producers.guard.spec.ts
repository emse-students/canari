/// <reference types="jest" />

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildMailCheckMessage } from '../utils/mail-check';

/**
 * THE PRODUCER GUARD (owner, 2026-12-24: every notification is a wake, so Google and Apple see no
 * community, salon, person or text). `messaging.push-envelope.spec.ts` ("payload-shape guard") drives
 * `sendPushToUser`; this file makes the OTHER producers impossible to add unseen.
 *
 * Every call of the FCM client in non-spec source is listed below with the spec that pins what it
 * sends. A new producer fails the count until someone lists it here AND pins its payload.
 */
const PRODUCERS: Record<string, { calls: number; pinnedBy: string }> = {
  // sendFcmForQueued: wake for a token at wakeVersion >= 1 (android exact fields, iOS no names); a
  // token below it is sent nothing (no full push exists since 2026-12-27).
  // sendPushToUser: wake for >= 2 (the shape guard), plus the ONE full push to a wake-capable token,
  // the untraced VSS activity (an iOS and an Android half), whose words are pinned neutral in
  // social-service push-content.spec.ts; a token below version 2 is sent nothing.
  // The welcome request: wake for >= 2, ids only otherwise (messaging.push-envelope.spec.ts).
  'services/messaging.service.ts': { calls: 5, pinnedBy: 'services/messaging.push-wake.spec.ts' },
  // The call ring and the ring end: ids only, never a name (decision N2), pinned by exact equality.
  'services/calls.service.ts': { calls: 2, pinnedBy: 'services/calls.service.spec.ts' },
  // The iPhone mail check: a silent push carrying only its type.
  'services/mail-check-push.service.ts': {
    calls: 1,
    pinnedBy: 'services/mail-check-push.service.spec.ts',
  },
};

const SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'migrations' ? [] : sourceFiles(path);
    return name.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(name) ? [path] : [];
  });
}

describe('push producers guard', () => {
  it('lists every site that hands a message to FCM, each with its pinning spec', () => {
    const found: Record<string, number> = {};
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, 'utf8');
      // Calls only: a comment naming `getMessaging().send()` is not a producer.
      const calls = text
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join('\n')
        .match(/getMessaging\(\)\s*\.(send|sendEach|sendEachForMulticast|sendMulticast)\(/g);
      if (calls) found[file.slice(SRC.length + 1).replace(/\\/g, '/')] = calls.length;
    }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(PRODUCERS).map(([file, p]) => [file, p.calls]))
    );
    for (const { pinnedBy } of Object.values(PRODUCERS)) {
      expect(statSync(join(SRC, pinnedBy)).isFile()).toBe(true);
    }
  });

  it('the iPhone mail check carries a type and a background flag, nothing else', () => {
    const message = buildMailCheckMessage('SENTINEL-token', 1_000);
    const apns = message.apns as {
      payload: Record<string, unknown>;
      headers: Record<string, string>;
    };
    expect(Object.keys(apns.payload).sort()).toEqual(['aps', 'type']);
    expect(apns.payload.aps).toEqual({ 'content-available': 1 });
    expect(apns.headers['apns-push-type']).toBe('background');
    expect(message).not.toHaveProperty('data');
    expect(message).not.toHaveProperty('notification');
  });
});
