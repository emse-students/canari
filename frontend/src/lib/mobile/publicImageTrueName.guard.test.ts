import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The native push halves ask for a public image by its TRUE NAME (`.webp`), as `withTrueImageName`
 * does for the web: a bare `/api/media/public/<id>` is one distinct dynamic address per image for the
 * host's crawl protection. The native halves are verified by compiling, so the address is pinned here.
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

describe('native public image address', () => {
  it('Android builds it through SocialPushIcon.publicMediaPath, never bare', () => {
    const kt = read(
      '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
    );
    expect(kt).toContain('SocialPushIcon.publicMediaPath(safe)');
    expect(kt).not.toMatch(/\/api\/media\/public\/\$safe"/);
    const helper = read(
      '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/push/SocialPushIcon.kt'
    );
    expect(helper).toContain('"/api/media/public/$safeMediaId.webp"');
  });

  it('iOS appends the true name in the notification extension', () => {
    const swift = read('../../../src-tauri/gen/apple/canari_NSE/NotificationService.swift');
    expect(swift).toContain('/api/media/public/\\(safe).webp');
    expect(swift).not.toMatch(/\/api\/media\/public\/\\\(safe\)"/);
  });
});
