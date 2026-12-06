import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The FCM service is not compilable on the JVM, so its `channel_read` branch is pinned as source:
 * it must hand the push's data to `ChannelReadFrame.dispatch` (whose forwarding of the read to the
 * cancel is proven by `ChannelReadFrameTest`) and pass the frame's read on to
 * `cancelConversationNotification`. Without that, `readAt` is parsed and dropped.
 */
const here = dirname(fileURLToPath(import.meta.url));
const service = readFileSync(
  resolve(
    here,
    '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
  ),
  'utf8'
);

describe('the channel_read branch of the FCM service', () => {
  const start = service.indexOf('if (msgType == "channel_read")');
  const branch = service.slice(start, service.indexOf('return\n        }', start));

  it('dispatches the frame and forwards its read to the cancel', () => {
    expect(start).toBeGreaterThan(0);
    expect(branch).toContain('ChannelReadFrame.dispatch(data)');
    expect(branch).toMatch(/cancelConversationNotification\(context, conversationId, frameRead\)/);
  });
});
