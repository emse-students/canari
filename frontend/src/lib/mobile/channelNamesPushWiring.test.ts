import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Sealed community state, E2c: the salon push that names its channel by id only. The server half is
 * main's (`PUSH_DEVICE_COMPOSED_TITLES`, migration 243); this test pins the Kotlin reader to it: it
 * composes from the sealed native copy ONLY when the payload carries no names, and reads the keys the
 * Rust answer writes.
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string): string => readFileSync(resolve(here, p), 'utf8');

const kotlin = read(
  '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
);

describe('the device-composed salon title (E2c) wiring', () => {
  it('the names the server strips are the payload keys the Kotlin reads', () => {
    const server = read(
      '../../../../apps/chat-delivery-service/src/utils/device-composed-titles.ts'
    );
    expect(server).toContain("PUSH_NAME_DATA_KEYS = ['workspaceName', 'channelName']");
    expect(kotlin).toContain('data["channelName"]');
    expect(kotlin).toContain('data["workspaceName"]');
    expect(kotlin).toContain('data["channelId"]');
  });

  it('the Android service reads the sealed copy only when the payload names nothing, and says a miss', () => {
    const at = kotlin.indexOf('val payloadChannel = data["channelName"]');
    expect(at).toBeGreaterThan(0);
    const block = kotlin.slice(at, at + 900);
    // The EXACT condition: inverting it, or dropping one operand, fails.
    expect(block).toMatch(
      /val held = if \(payloadChannel == null && payloadWorkspace == null\) \{\s*heldChannelNames\(channelId, cacheKey\)\s*\} else null/
    );
    expect(block).toMatch(
      /val channelName = payloadChannel \?: held\?\.second\s*\?: res\.getString\(R\.string\.notif_channel_unnamed\)/
    );
    const helper = kotlin.slice(kotlin.indexOf('private fun heldChannelNames('));
    expect(helper.slice(0, 2500)).toMatch(/Log\.w\(TAG, "\[CHANNEL_NAMES\][^"]*no name is held/);
  });

  it('the Kotlin reads of the names answer are the keys the Rust answer writes, and an empty one is absent', () => {
    const rust = read('../../../src-tauri/src/commands/channel_names.rs');
    const answer = /Ok\(names\) => serde_json::json!\(\{([\s\S]*?)\}\)/.exec(rust)?.[1] ?? '';
    const rustKeys = [...answer.matchAll(/"(\w+)":/g)].map((m) => m[1]);
    expect(rustKeys).toEqual(['title', 'workspace', 'channel']);
    const from = kotlin.indexOf('private fun heldChannelNames(');
    const helper = kotlin.slice(from, kotlin.indexOf('\n    /**', from));
    const reads = [...helper.matchAll(/answer\.(?:optString|isNull)\("(\w+)"\)/g)].map((m) => m[1]);
    for (const key of new Set(reads)) {
      if (key === 'reason') continue; // the Err arm's token, a separate key of the same answer
      expect(rustKeys).toContain(key);
    }
    expect(reads).toEqual(expect.arrayContaining(['workspace', 'channel']));
    expect(helper).toMatch(/answer\.optString\("workspace"\)\.takeIf \{ it\.isNotEmpty\(\) \}/);
    expect(helper).toMatch(/answer\.optString\("channel"\)\.takeIf \{ it\.isNotEmpty\(\) \}/);
    expect(rust).toContain('"reason": absent.token()');
  });
});
