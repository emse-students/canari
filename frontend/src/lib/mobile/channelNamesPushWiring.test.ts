import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Sealed community state, E2c: the salon push that names its channel by id only.
 *
 * Three spellings of one contract and nothing between them but this test: the instruction key
 * social-service sends (`composeTitleFrom`), the same key chat-delivery reads and removes, and the
 * Kotlin reader that composes from the sealed native copy ONLY when the payload carries no names.
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string): string => readFileSync(resolve(here, p), 'utf8');

const social = read('../../../../apps/social-service/src/channels/channel-push-title.ts');
const socialService = read('../../../../apps/social-service/src/channels/channel.service.ts');
const delivery = read('../../../../apps/chat-delivery-service/src/utils/app-version.ts');
const deliveryService = read(
  '../../../../apps/chat-delivery-service/src/services/messaging.service.ts'
);
const kotlin = read(
  '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
);

const keyOf = (src: string): string | undefined =>
  /COMPOSE_TITLE_FROM_DATA_KEY = '([^']+)'/.exec(src)?.[1];

describe('the device-composed salon title (E2c) wiring', () => {
  it('the writer and the reader of the instruction spell it the same, and it is never forwarded', () => {
    expect(keyOf(social)).toBe('composeTitleFrom');
    expect(keyOf(delivery)).toBe(keyOf(social));
    expect(deliveryService).toContain('[COMPOSE_TITLE_FROM_DATA_KEY]: composeFrom');
    // The Kotlin service never reads the instruction: it is for the server alone.
    expect(kotlin).not.toContain('composeTitleFrom');
  });

  it('the fan-out sends the instruction only through the switch, which is OFF unless set', () => {
    expect(socialService).toContain('const composeFrom = deviceTitleFloor();');
    expect(socialService).toContain(
      'if (composeFrom) data[COMPOSE_TITLE_FROM_DATA_KEY] = composeFrom;'
    );
    expect(social).toContain('process.env.CHANNEL_PUSH_COMPOSE_TITLE_FROM');
  });

  it('the Android service reads the sealed copy only when the payload names nothing, and says a miss', () => {
    const at = kotlin.indexOf('val payloadChannel = data["channelName"]');
    expect(at).toBeGreaterThan(0);
    const block = kotlin.slice(at, at + 900);
    expect(block).toContain('payloadChannel == null && payloadWorkspace == null');
    expect(block).toContain('heldChannelNames(channelId, cacheKey)');
    const helper = kotlin.slice(kotlin.indexOf('private fun heldChannelNames('));
    expect(helper.slice(0, 2500)).toMatch(/Log\.w\(TAG, "\[CHANNEL_NAMES\][^"]*no name is held/);
  });
});
