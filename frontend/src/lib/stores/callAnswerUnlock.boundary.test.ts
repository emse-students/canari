import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSource, relativeTo, sourceFiles } from '../../test/sourceTree';
import { callView } from './callView.svelte';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn() } }));

/**
 * THE KEYPAD HELD OVER A SESSION OPENED FOR A CALL IS A SECURITY BOUNDARY (owner decision of
 * 2026-12-05; calls.md, "Answering without the app lock"). The session is up and its key is in
 * memory, so the only thing between the person holding the phone and the messages is what the app
 * DRAWS. Each way out is pinned here:
 * - a deep link and a notification tap only NAVIGATE, and the root layout mounts no page, no
 *   navigation and no feed while the hold stands, whatever the path;
 * - Back and a tap on the call bar never take the keypad down (the keypad is not dismissible -
 *   `PinModal.gate.svelte.test.ts` - and the call stays a bar under the lock);
 * - the call's end releases nothing: nothing of the call reaches the hold;
 * - only a passed lock (a PIN the server accepted, a fingerprint) or a sign-out ends it.
 */

const sources = () =>
  sourceFiles({
    under: 'src',
    extensions: ['ts', 'svelte'],
    tests: 'exclude',
    skipDirs: ['wasm', 'proto'],
  });

/** The files, relative to `src`, whose text contains `needle`. */
function filesCalling(needle: string): string[] {
  return sources()
    .filter(({ text }) => text.includes(needle))
    .map(({ path }) => relativeTo(path, 'src'))
    .sort();
}

afterEach(() => {
  callView.setLocked(false);
  callView.reset();
});

describe('the root layout mounts nothing of the account while the hold stands', () => {
  const layout = readSource('src/routes/+layout.svelte');

  it('reads the hold alone - no path, so no navigation can lift it', () => {
    expect(layout).toContain('const heldForCall = $derived(appLockHeldForCall());');
  });

  it('every page render is behind the hold (a deep link, a notification tap land on nothing)', () => {
    const renders = [...layout.matchAll(/\{#if ([^}]*)\}\s*\{@render children/g)];
    expect(renders.length).toBeGreaterThan(0);
    for (const [, condition] of renders) expect(condition).toContain('!heldForCall');
  });

  it('no navigation chrome is mounted: sidebar, top bar, web tab bar, native tab bar', () => {
    expect(layout).toMatch(/\{#if [^}]*!heldForCall\}\s*<AppSidebar \/>/);
    expect(layout).toMatch(/\{#if [^}]*!heldForCall\}\s*<Navbar \/>/);
    expect(layout).toMatch(/const showBottomNav = \$derived\([^)]*!heldForCall\s*\)/);
    expect(layout).toMatch(/<NativeTabBar\s+visible=\{[^}]*!heldForCall\}/);
  });

  it('no announcement or guided tour is drawn over the keypad', () => {
    expect(layout).toMatch(
      /\{#if !heldForCall\}\s*<AnnouncementModal \/>[\s\S]*?<GuideOverlay [^>]*\/>\s*\{\/if\}/
    );
  });
});

describe('who may hold and who may release', () => {
  it('only the call-only unlock flow holds the lock', () => {
    expect(filesCalling('holdAppLockForCall(')).toEqual([
      'lib/composables/session/callAnswerUnlockFlow.ts',
      'lib/stores/callAnswerUnlock.svelte.ts',
    ]);
  });

  it('only a passed lock (the flow) and a sign-out release it - never the call', () => {
    expect(filesCalling('releaseAppLockHold(')).toEqual([
      'lib/composables/session/callAnswerUnlockFlow.ts',
      'lib/composables/useChannelWorkspaces.svelte.ts',
      'lib/stores/callAnswerUnlock.svelte.ts',
    ]);
  });

  it('nothing of the call reads or moves the hold, so its end cannot lift it', () => {
    const touching = filesCalling('callAnswerUnlock');
    for (const path of touching) {
      expect(path).not.toMatch(/services\/CallService|callView|CallBanner|CallOverlay/);
    }
  });

  it('the call-only login writes no biometric proof and marks nothing unattended', () => {
    const auth = readSource('src/lib/composables/session/sessionAuth.ts');
    const start = auth.indexOf('export async function callAnswerLoginImpl(');
    expect(start).toBeGreaterThan(0);
    const body = auth.slice(start, auth.indexOf('\n}\n', start));
    expect(body).toContain('unattendedKeyRead: true');
    expect(body).not.toContain('recordPromptedBiometricUnlock');
    expect(body).not.toContain('noteUnlockUnattended');
  });
});

describe('the shell keeps its keypad while the hold stands', () => {
  const shell = readSource('src/lib/components/layout/ChatBackgroundService.svelte');

  it("the login's own dismissal leaves the keypad up", () => {
    expect(shell).toMatch(
      /function dismissAuthPrompts\(\) \{\s*if \(appLockHeldForCall\(\)\) \{[\s\S]*?return;\s*\}/
    );
  });

  it('a PIN submit and the fingerprint button pass the held lock, never run a second login', () => {
    expect(shell).toMatch(
      /function handlePinSubmit\(submittedPin: string\) \{\s*if \(appLockHeldForCall\(\)\) \{\s*void passHeldLockWith\('pin', submittedPin\);\s*return;/
    );
    expect(shell).toMatch(
      /async function handleBiometricFromModal\(\) \{\s*if \(appLockHeldForCall\(\)\) \{\s*void passHeldLockWith\('biometric'\);\s*return;/
    );
  });

  it('the keypad offers no reset and no "stay signed in" over a live session', () => {
    expect(shell).toContain('showStaySignedIn={showStaySignedIn && !appLockHeldForCall()}');
    expect(shell).toMatch(/onForgotPinReset=\{!appLockHeldForCall\(\) &&/);
  });

  it('the call is drawn as a bar under the keypad', () => {
    expect(shell).toContain('callView.setLocked(showPinModal)');
  });
});

describe('the call surfaces under the keypad', () => {
  it('a tap on the call bar does not bring the full screen over the keypad', () => {
    callView.setLocked(true);
    callView.minimise();
    callView.expand();
    expect(callView.showsFullScreen).toBe(false);
  });

  it('Back (minimise) and the call ending leave it a bar while the keypad is up', () => {
    callView.setLocked(true);
    callView.minimise();
    expect(callView.showsFullScreen).toBe(false);
    callView.reset();
    expect(callView.showsFullScreen).toBe(false);
  });
});
