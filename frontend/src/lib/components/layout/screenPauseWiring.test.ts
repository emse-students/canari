import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Source guards on what pauses the socket and runs the resume sequence: THE SCREEN FACT.
 *
 * WHAT BROKE (1.8.4-alpha.1 reading, Mi 9T, 2026-11-29): three spells of 17-36 s in which the
 * Android activity was paused (`[FOREGROUND] app in the background`) while its WebView kept
 * reporting `visible` - no `[CHAT_VIEW] page hidden`, no `[LIFECYCLE] App in background`. The pause
 * was keyed on `visibilitychange`, so it never ran: the socket pinged into the link the OS was
 * starving, died in silence, and the watchdog closed it 10-17 s after the return
 * (`4 pings without server response - closing zombie connection`), while the presence poll's
 * starved request was logged as `server unreachable`. The edge now comes from `onAppScreenChange`,
 * whose behaviour `appForeground.test.ts` and `backgroundPausableInterval.test.ts` drive.
 *
 * A SOURCE GUARD, like `reconnectListingWiring.test.ts`: the wiring sits in an `onMount` of a
 * component whose harness would fake the session, the native bridge and the DOM.
 */
// From `process.cwd()`, for the reason `sessionExpiredRelease.test.ts` gives.
const source = readFileSync(
  join(process.cwd(), 'src/lib/components/layout/ChatBackgroundService.svelte'),
  'utf8'
);

describe('ChatBackgroundService - the pause and the resume follow the screen, not the visibility API', () => {
  it('subscribes the pause/resume handler to onAppScreenChange and releases it on teardown', () => {
    expect(source).toMatch(/const stopScreenChange = onAppScreenChange\(handleScreenChange\);/);
    expect(source).toMatch(/\n\s+stopScreenChange\(\);/);
  });

  it('decides from the edge it is handed, never from document.visibilityState', () => {
    const start = source.indexOf('const handleScreenChange = (onScreen: boolean) => {');
    const end = source.indexOf('const handleOnlineResume = () => {');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    expect(handler).toContain('if (!onScreen && globalSession.isLoggedIn) {');
    expect(handler).toContain('globalSession.pauseConnection();');
    expect(handler).toContain('if (onScreen && globalSession.isLoggedIn) {');
    expect(handler).not.toMatch(/visibilityState/);
  });

  it('no longer listens to visibilitychange for the pause', () => {
    expect(source).not.toMatch(/addEventListener\('visibilitychange', handleVisibilityChange\)/);
  });

  it('polls the FCM cache only while the app is on screen', () => {
    expect(source).toContain(
      'if (!isAppOnScreen() || globalMessaging.isMessageCatchupActive) return;'
    );
  });
});
