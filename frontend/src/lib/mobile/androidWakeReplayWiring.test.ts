import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * A HELD WAKE'S REPLAY DRAWS SILENTLY AFTER ITS NOTICE ALERTED: THE WIRING.
 *
 * The decision is tested on the JVM (`AlertedMessageTest`); this pins what no JVM test reaches: the
 * push path hands its queue row to the draw, and the draw puts it in the identity the notice set is
 * asked about. Without either edit the replay alerts a second time.
 * Mechanism: docs/wiki/frontend/mobile.md, "The not-loaded notice is an ANNOUNCEMENT".
 */
const here = dirname(fileURLToPath(import.meta.url));
const service = readFileSync(
  resolve(
    here,
    '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
  ),
  'utf8'
);

describe('the replay of a held wake names its queue row', () => {
  it('hands the row from the push path to showMessageNotification', () => {
    expect(service).toContain('queuedId = queuedMessageId.orEmpty(),');
  });

  it('builds the drawn identity with that row', () => {
    expect(service).toContain(
      'val drawn = AlertedMessage.Identity(senderId, sentAt, serverAt, queuedId)'
    );
  });
});
