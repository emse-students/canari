import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSource, relativeTo, sourceFiles } from '../../test/sourceTree';
import { callView } from './callView.svelte';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn() } }));

/**
 * THE KEYPAD HELD OVER A SESSION OPENED FOR A CALL IS A SECURITY BOUNDARY (owner decision of
 * 2026-12-05; calls-answer-without-app-lock.md, "Answering without the app lock"). The session is up and its key is in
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
    expect(layout).toMatch(/<NativeTabBar\s+visible=\{[^}]*!heldForCall\s*\}/);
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

  it("only a passed lock (the flow), a sign-out and the session's end release it - never the call", () => {
    expect(filesCalling('releaseAppLockHold(')).toEqual([
      'lib/composables/session/callAnswerUnlockFlow.ts',
      'lib/composables/session/sessionAuth.ts',
      'lib/composables/useChannelWorkspaces.svelte.ts',
      'lib/stores/callAnswerUnlock.svelte.ts',
    ]);
    const auth = readSource('src/lib/composables/session/sessionAuth.ts');
    const end = auth.slice(auth.indexOf('export function endSessionImpl('));
    expect(end.slice(0, end.indexOf('if (!ctx.isLoggedIn())'))).toContain(
      "releaseAppLockHold('the session ended', cb.log);"
    );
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
    expect(shell).toMatch(/onForgotPinReset=\{\s*!appLockHeldForCall\(\) &&/);
  });

  it('the call is drawn as a bar under the keypad', () => {
    expect(shell).toContain('callView.setLocked(showPinModal)');
  });

  it('the keypad cannot be left while held: no close, so no "delete my account" link', () => {
    expect(shell).toMatch(/onClose=\{\s*appLockHeldForCall\(\)\s*\? undefined/);
    const modal = readSource('src/lib/components/auth/PinModal.svelte');
    expect(modal).toMatch(/\{#if onClose\}\s*<a\s+href="\/profile"/);
  });

  it('no device restart and no PIN recovery is offered over a held session', () => {
    expect(shell).toMatch(/onRestartDevice=\{\s*!appLockHeldForCall\(\) &&/);
    expect(shell).toContain('onRecoverPin={canRecoverPin && !appLockHeldForCall()');
  });

  it('M2: no fingerprint can be enrolled on a held session, and the keypad is up before any await', () => {
    expect(shell).toMatch(
      /if \(showPinModal \|\| showBiometricSheet\) return;[\s\S]{0,400}?if \(appLockHeldForCall\(\)\) return;\s*\n\s*biometricCheckedForEnrollment = true;/
    );
    expect(shell).toMatch(
      /async function handleBiometricEnroll\(\) \{\s*showBiometricEnrollSheet = false;\s*if \(appLockHeldForCall\(\)\) \{/
    );
    const flow = shell.slice(shell.indexOf("if (outcome !== 'opened') return false;"));
    expect(flow.indexOf('showPinGate(')).toBeGreaterThan(0);
    expect(flow.indexOf('showPinGate(')).toBeLessThan(flow.indexOf('await '));
  });

  it('M2: the fingerprint passes the held lock only for an account whose lock is the fingerprint', () => {
    const pass = shell.slice(shell.indexOf('async function passHeldLockWith('));
    expect(pass.slice(0, pass.indexOf('provePresence'))).toContain(
      'if (!(await BiometricService.isConfigured().catch(() => false))) {'
    );
  });

  it('M5: a PIN login under way wins over the call, and the flag is never cleared for another login', () => {
    expect(shell).toMatch(
      /sessionIdle: \(\) =>\s*!globalSession\.isLoggedIn &&\s*!pinLoading &&\s*\(ownsLoginFlag \|\| !globalSession\.isLoginInProgress\)/
    );
    expect(shell).toContain('if (ownsLoginFlag) globalSession.isLoginInProgress = false;');
    expect(shell).toMatch(
      /outcome === 'failed' && ownsLoginFlag && !globalSession\.isLoggedIn\) \{\s*globalSession\.isLoginInProgress = true;/
    );
  });
});

describe('M1: nothing of the account leaves through the share host while held', () => {
  const host = readSource('src/lib/components/layout/IncomingShareHost.svelte');

  it('the share picker never opens over a held session (the share stays pending)', () => {
    expect(host).toMatch(
      /const pickerOpen = \$derived\(\s*globalSession\.isLoggedIn &&\s*!appLockHeldForCall\(\) &&/
    );
  });

  it('no conversation name is published to the share sheet while held', () => {
    expect(host).toContain('signedIn: globalSession.isLoggedIn && !appLockHeldForCall(),');
  });
});

/**
 * S5: EVERY SURFACE MOUNTED OUTSIDE THE PAGE IS CLASSIFIED. The layout's page render is gated, but
 * the root layout and the shell mount more: each component either sits behind `!heldForCall`, reads
 * the hold itself, or is named here with why it shows nothing of the account. A new component in
 * either file fails this test until it is classified.
 *
 * WHAT THIS TEST DOES NOT SEE - a static read of two files, so its proof stops at their text:
 * - a surface NESTED inside a classified component: only the root layout's and the shell's own
 *   tags are read, so a child a "shows nothing" component mounts later is not classified here;
 * - a component mounted from script (`mount()`) or through `<svelte:component>` / a dynamic tag:
 *   no tag of the component's name appears, so the scan never meets it;
 * - a component used TWICE in one file: it is classified by name, once, so a second use outside
 *   the `!heldForCall` block passes on the first use's classification;
 * - an account read other than `globalSession.isLoggedIn` (the user id, a store of conversations,
 *   a notification count): only `isLoggedIn` readers are listed, so a surface gated on another
 *   account fact is not asked whether it also reads the hold.
 * Each of these needs a review of the change that introduces it; this test is the floor.
 */
describe('S5: the surfaces outside the page render are each classified', () => {
  const layout = readSource('src/routes/+layout.svelte');
  const shell = readSource('src/lib/components/layout/ChatBackgroundService.svelte');
  const tagsOf = (src: string) =>
    [...src.slice(src.lastIndexOf('</script>')).matchAll(/<([A-Z][A-Za-z]*)\b/g)]
      .map(([, t]) => t)
      .filter((t, i, all) => all.indexOf(t) === i)
      .sort();

  /** Behind a `{#if ...heldForCall...}` of the layout, or a prop the hold switches off. */
  const GATED_IN_LAYOUT: Record<string, RegExp> = {
    AppSidebar: /\{#if [^}]*!heldForCall\}\s*<AppSidebar/,
    Navbar: /\{#if [^}]*!heldForCall\}\s*<Navbar/,
    MobileHeader:
      /\{#if [^}]*!heldForCall\}\s*<Navbar \/>\s*\{#if !isMobileConvoOpen[^}]*\}\s*<MobileHeader/,
    BottomNav: /const showBottomNav = \$derived\([^)]*!heldForCall\s*\)/,
    NativeTabBar: /<NativeTabBar\s+visible=\{[^}]*!heldForCall\s*\}/,
    AnnouncementModal: /\{#if !heldForCall\}\s*<AnnouncementModal/,
    GuideOverlay: /\{#if !heldForCall\}\s*<AnnouncementModal \/>[\s\S]*?<GuideOverlay/,
    PublishQueueBanner: /\{#if !heldForCall\}\s*<PublishQueueBanner/,
    MaintenanceAdminBanner:
      /\{#if showMaintenanceAdminBanner && !heldForCall\}\s*<MaintenanceAdminBanner/,
  };
  /** Shown over a held session, each with why it shows nothing of the account. */
  const NO_ACCOUNT_CONTENT: Record<string, string> = {
    SeoHead: 'the document head: title and meta of the route, no account data',
    LeaveInAppBrowser: 'replaces the whole app in an in-app browser; no session there',
    PlatformGateOverlay: 'update and maintenance gate; its one action signs out',
    AccountSuspendedOverlay: 'suspension screen; its one action signs out',
    IdentitySplitOverlay: 'a fixed text and a sign-out button',
    SectionBackdrop: 'a decorative layer, aria-hidden, no account content',
    MlsFatalErrorBanner: 'a fixed error text; its actions reload or clear the error',
    CallBanner: 'the call itself, which the hold is for',
    ConnectionAnnouncer: 'the connection state, no account data',
    ChatBackgroundService: 'the shell: reads the hold itself (pinned above)',
    OwedWritesService: 'draws nothing; sends writes the member made before (reads isLoggedIn)',
    BootGate: 'the boot spinner and its retry (reads isLoggedIn to settle the boot)',
    ToastContainer: 'transient texts; the hold mounts no surface that raises one about content',
    ConfirmDialog: 'answers a question a surface asked; none is mounted while held',
  };
  /** Mounted by the shell: each reads the hold, or is the call or the gate itself. */
  const SHELL: Record<string, string> = {
    PinModal: 'the keypad: the gate itself',
    BiometricBottomSheet: 'the unlock sheet: a step of the gate',
    BiometricEnrollSheet: 'opened only by the enrolment effect, which refuses while held (M2)',
    ChangePinModal: 'opened from the settings page, which is not mounted while held',
    CallOverlay: 'the call, a bar under the keypad (callView.setLocked)',
    IncomingShareHost: 'reads the hold: no picker and no share-sheet publish while held (M1)',
  };

  it('every component of the root layout is gated or classified', () => {
    for (const tag of tagsOf(layout)) {
      if (tag in GATED_IN_LAYOUT) expect(layout, tag).toMatch(GATED_IN_LAYOUT[tag]);
      else expect(NO_ACCOUNT_CONTENT, `${tag} is neither gated nor classified`).toHaveProperty(tag);
    }
  });

  it('every component the shell mounts is classified', () => {
    for (const tag of tagsOf(shell)) {
      expect(SHELL, `${tag} (shell) is not classified`).toHaveProperty(tag);
    }
    expect(readSource('src/lib/components/layout/IncomingShareHost.svelte')).toContain(
      'appLockHeldForCall()'
    );
  });

  it('a classified surface that reads isLoggedIn is one named as such', () => {
    const readsLogin = ['OwedWritesService', 'BootGate'];
    const files: Record<string, string> = {
      OwedWritesService: 'src/lib/components/layout/OwedWritesService.svelte',
      BootGate: 'src/lib/components/layout/BootGate.svelte',
      PlatformGateOverlay: 'src/lib/components/shared/PlatformGateOverlay.svelte',
      AccountSuspendedOverlay: 'src/lib/components/shared/AccountSuspendedOverlay.svelte',
      IdentitySplitOverlay: 'src/lib/components/shared/IdentitySplitOverlay.svelte',
      MlsFatalErrorBanner: 'src/lib/components/shared/MlsFatalErrorBanner.svelte',
      CallBanner: 'src/lib/components/layout/CallBanner.svelte',
      ConnectionAnnouncer: 'src/lib/components/shared/ConnectionAnnouncer.svelte',
      ToastContainer: 'src/lib/components/ui/ToastContainer.svelte',
      ConfirmDialog: 'src/lib/components/shared/ConfirmDialog.svelte',
    };
    for (const [tag, path] of Object.entries(files)) {
      const reads = readSource(path).includes('isLoggedIn');
      expect(reads, `${tag} reads isLoggedIn`).toBe(readsLogin.includes(tag));
    }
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
