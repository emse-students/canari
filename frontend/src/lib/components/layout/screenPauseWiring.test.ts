import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The one wiring fact `screenLifecycle.test.ts` cannot reach: that `ChatBackgroundService` hands the
 * SCREEN edges to the sequence, and reads the screen fact wherever it used to read the visibility API.
 *
 * WHAT BROKE (1.8.4-alpha.1 reading, Mi 9T, 2026-11-29): three `onPause` spells with the WebView still
 * `visible` - the pause was keyed on `visibilitychange`, never ran, and the socket died off screen
 * (`4 pings without server response`). The behaviour of the sequence is driven in
 * `screenLifecycle.test.ts`; the edge itself in `appForeground.test.ts`.
 *
 * A SOURCE GUARD, like `reconnectListingWiring.test.ts`: the wiring sits in an `onMount` of a
 * component whose harness would fake the session, the native bridge and the DOM.
 */
// From `process.cwd()`, for the reason `sessionExpiredRelease.test.ts` gives.
const source = readFileSync(
  join(process.cwd(), 'src/lib/components/layout/ChatBackgroundService.svelte'),
  'utf8'
);

describe('ChatBackgroundService - every lifecycle decision reads the screen, not the visibility API', () => {
  it('hands the screen edges to the leave/return sequence and releases the subscription', () => {
    expect(source).toContain('const screenLifecycle = createScreenLifecycle({');
    expect(source).toMatch(/const stopScreenChange = onAppScreenChange\(handleScreenChange\);/);
    expect(source).toMatch(/\n\s+stopScreenChange\(\);/);
  });

  it('reads document visibility nowhere', () => {
    expect(source).not.toMatch(/document\.visibilityState|document\.hidden/);
    expect(source).not.toMatch(/addEventListener\('visibilitychange'/);
  });
});
