// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * SIGNING OUT OF CANARI ENDS THE MICONNECT SESSION (user decision, 2026-10-14).
 *
 * Before this, a sign-out revoked Canari's session and left MiConnect's cookie alive, so the next
 * "Se connecter" came straight back as the account that had just left - on the Mi 9T the user could
 * not reach their own account at all. These tests pin the three halves the client owns: the
 * id_token is KEPT at sign-in (Authentik's end-session refuses a return address without it), the
 * sign-out builds the end-session request from it, and every sign-out a person CHOSE goes through
 * that, while a dead session does not.
 */

const mobile = vi.hoisted(() => ({ value: false }));
const invokeMock = vi.hoisted(() => vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>());
const gotoMock = vi.hoisted(() => vi.fn<(href: string, opts?: unknown) => Promise<void>>());

vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'user-1',
  saveUserLocally: vi.fn(),
  clearUserLocally: vi.fn(),
}));
vi.mock('$lib/utils/appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appVersion')>()),
  isMobileTauriRuntime: () => mobile.value,
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invokeMock(cmd, args),
  isTauri: () => false,
}));
vi.mock('$app/navigation', () => ({
  goto: (href: string, opts?: unknown) => gotoMock(href, opts),
}));

vi.stubEnv('VITE_AUTHENTIK_URL', 'https://auth.example');
vi.stubEnv('VITE_AUTHENTIK_CLIENT_ID', 'client');

const {
  planMiconnectSignOut,
  handleOidcCallback,
  leaveSignedOut,
  startOidcLogin,
  schoolMailAddress,
  accountHasNoSchoolMail,
  onSchoolMailWritten,
  schoolMailActivationEmpty,
  adoptRestoredSession,
  startSchoolMailActivation,
  clearAuth,
  leaveAfterPassingEnding,
} = await import('$lib/stores/auth');

/** A promise the test settles by hand - the in-app browser's answer, which comes when its sheet goes. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const { connectivity } = await import('$lib/stores/connectivity.svelte');

const ISSUER = 'https://auth.example/application/o/canari/';

/** An unsigned id_token carrying `iss` - the client never verifies it, Authentik does. */
function idToken(iss = ISSUER): string {
  const claims = btoa(JSON.stringify({ iss, sub: 'user-1', aud: 'client' }));
  return `h.${claims.replace(/=+$/, '')}.s`;
}

const base = {
  idToken: idToken(),
  authentikBase: 'https://auth.example',
  mobile: false,
  offline: false,
  webLoginUrl: 'https://canari.example/login',
};

describe('the end-session request a sign-out makes', () => {
  it('sends the web document to the issuer end-session, coming back to /login', () => {
    const plan = planMiconnectSignOut(base);
    expect(plan.kind).toBe('navigate-document');
    const url = new URL((plan as { url: string }).url);
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}end-session/`);
    expect(url.searchParams.get('id_token_hint')).toBe(base.idToken);
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('https://canari.example/login');
  });

  it('sends a phone app through its in-app browser, coming back on the app scheme', () => {
    const plan = planMiconnectSignOut({ ...base, mobile: true });
    expect(plan.kind).toBe('in-app-browser');
    const url = new URL((plan as { url: string }).url);
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('fr.emse.canari://signed-out');
  });

  it('does not hand the document to MiConnect when the device is known to be offline', () => {
    expect(planMiconnectSignOut({ ...base, offline: true })).toEqual({
      kind: 'local-only',
      reason: 'offline',
    });
  });

  it('cannot ask without an id_token - Authentik refuses the return address without one', () => {
    expect(planMiconnectSignOut({ ...base, idToken: null })).toEqual({
      kind: 'local-only',
      reason: 'no-id-token',
    });
  });

  it('refuses an issuer on another origin than the build names', () => {
    expect(
      planMiconnectSignOut({ ...base, idToken: idToken('https://evil.example/application/o/x/') })
    ).toEqual({ kind: 'local-only', reason: 'foreign-issuer' });
  });
});

describe('from sign-in to sign-out', () => {
  beforeEach(() => {
    mobile.value = true;
    invokeMock.mockReset().mockResolvedValue({ outcome: 'completed' });
    gotoMock.mockReset().mockResolvedValue(undefined);
    connectivity.reset();
    localStorage.clear();
  });

  /** Runs the real OIDC callback with core-service answering `body`. */
  async function signIn(body: Record<string, unknown>): Promise<void> {
    localStorage.setItem('canari_oidc_state', 'st');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))
    );
    await handleOidcCallback('code', 'st');
  }

  it('ends MiConnect with the id_token the sign-in kept, then goes to /login', async () => {
    const token = idToken();
    await signIn({ access_token: 'h.e30.s', id_token: token, user: { id: 'user-1' } });

    await leaveSignedOut();

    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [cmd, args] = invokeMock.mock.calls[0]!;
    expect(cmd).toBe('plugin:customtabs|open_custom_tab');
    const url = new URL((args as { url: string }).url);
    expect(url.searchParams.get('id_token_hint')).toBe(token);
    expect(gotoMock).toHaveBeenCalledWith('/login', { replace: true });
  });

  it('uses the id_token once: a second sign-out has nothing to send and says so', async () => {
    await signIn({ access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-1' } });
    await leaveSignedOut();
    invokeMock.mockClear();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await leaveSignedOut();

    expect(invokeMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('MiConnect session NOT ended'));
    expect(gotoMock).toHaveBeenLastCalledWith('/login', { replace: true });
    warn.mockRestore();
  });

  it('a sign-in without an id_token forgets the previous one rather than ending the wrong session', async () => {
    await signIn({ access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-1' } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await signIn({ access_token: 'h.e30.s', user: { id: 'user-2' } });

    await leaveSignedOut();

    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('keeps which source THIS sign-in came through, replaced by every sign-in, accused when absent', async () => {
    const KEY = 'canari_oidc_signin_via_alumni';
    const base = { access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-1' } };
    await signIn({ ...base, signin_via_alumni: true });
    expect(localStorage.getItem(KEY)).toBe('yes');
    await signIn({ ...base, signin_via_alumni: false });
    expect(localStorage.getItem(KEY)).toBe('no');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await signIn(base);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no signin_via_alumni'));
    warn.mockRestore();
  });

  it('forgets the source at sign-out and on a non-MiConnect adoption, so none outlives its sign-in', async () => {
    const KEY = 'canari_oidc_signin_via_alumni';
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      user: { id: 'user-1' },
      signin_via_alumni: true,
    });
    expect(localStorage.getItem(KEY)).toBe('yes');
    await leaveSignedOut();
    expect(localStorage.getItem(KEY)).toBeNull();

    // A restored session is not a MiConnect sign-in: the previous source must not survive it.
    localStorage.setItem(KEY, 'yes');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await adoptRestoredSession({ access_token: 'h.e30.s', user: { id: 'user-1' } } as never);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('keeps the school address a sign-in carried for the mail sign-in, and drops it at sign-out', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      school_mail: 'Jane.Doe@etu.emse.fr',
      user: { id: 'user-1' },
    });
    expect(await schoolMailAddress()).toBe('jane.doe@etu.emse.fr');
    // Logged by class, never by value.
    expect(log.mock.calls.flat().join(' ')).not.toContain('jane.doe');

    // A sign-in without the claim (Alumni account, or MiConnect before the blueprint) forgets it.
    await signIn({ access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-2' } });
    expect(await schoolMailAddress()).toBeNull();

    // One off the school domains is not kept, and says so without naming it.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      school_mail: 'someone@example.org',
      user: { id: 'user-3' },
    });
    expect(await schoolMailAddress()).toBeNull();
    expect(warn.mock.calls.flat().join(' ')).not.toContain('example.org');

    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      school_mail: 'john.roe@emse.fr',
      user: { id: 'user-4' },
    });
    expect(await schoolMailAddress()).toBe('john.roe@emse.fr');
    await clearAuth('session-expired');
    expect(await schoolMailAddress()).toBeNull();
    log.mockRestore();
    warn.mockRestore();
  });

  it('keeps "this account can never have a school address" as its own fact, set and cleared by every sign-in (D10)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      no_school_mail: true,
      user: { id: 'user-1' },
    });
    expect(await accountHasNoSchoolMail()).toBe(true);
    expect(await schoolMailAddress()).toBeNull();
    // A sign-in that says nothing (an ungranted scope) is "not known" again - never a stale "never".
    await signIn({ access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-1' } });
    expect(await accountHasNoSchoolMail()).toBe(false);
    // An address replaces it.
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      no_school_mail: true,
      user: { id: 'user-1' },
    });
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      school_mail: 'jane.doe@etu.emse.fr',
      user: { id: 'user-1' },
    });
    expect(await accountHasNoSchoolMail()).toBe(false);
    expect(await schoolMailAddress()).toBe('jane.doe@etu.emse.fr');
    // And it goes with the account at sign-out, like the address.
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      no_school_mail: true,
      user: { id: 'user-2' },
    });
    await clearAuth('session-expired');
    expect(await accountHasNoSchoolMail()).toBe(false);
    log.mockRestore();
  });

  it('a restored session KEEPS the school address and "never one" the device holds: it never erases them', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      no_school_mail: true,
      user: { id: 'user-1' },
    });
    expect(await accountHasNoSchoolMail()).toBe(true);
    await adoptRestoredSession({ access_token: 'h.e30.s', user: { id: 'user-1' } } as never);
    expect(await accountHasNoSchoolMail()).toBe(true);
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      school_mail: 'jane.doe@etu.emse.fr',
      user: { id: 'user-1' },
    });
    await adoptRestoredSession({ access_token: 'h.e30.s', user: { id: 'user-1' } } as never);
    expect(await schoolMailAddress()).toBe('jane.doe@etu.emse.fr');
    log.mockRestore();
  });

  it('tells the school-mail readers when a MiConnect sign-in wrote the address, and not on a restore', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const heard = vi.fn();
    const stop = onSchoolMailWritten(heard);
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      school_mail: 'jane.doe@etu.emse.fr',
      user: { id: 'user-1' },
    });
    expect(heard).toHaveBeenCalledTimes(1);
    await adoptRestoredSession({ access_token: 'h.e30.s', user: { id: 'user-1' } } as never);
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    await signIn({ access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-1' } });
    expect(heard).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it('an "Activer" that comes back with no address is flagged for the card, and warned; an address clears it', async () => {
    invokeMock.mockResolvedValue({ outcome: 'completed' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await startSchoolMailActivation('/posts');
    await signIn({ access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-1' } });
    expect(await schoolMailActivationEmpty()).toBe(true);
    expect(await schoolMailAddress()).toBeNull();
    // A plain sign-in (no "Activer" pending) leaves the flag as it was.
    await startSchoolMailActivation('/posts');
    expect(await schoolMailActivationEmpty()).toBe(false);
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      school_mail: 'jane.doe@etu.emse.fr',
      user: { id: 'user-1' },
    });
    expect(await schoolMailActivationEmpty()).toBe(false);
    log.mockRestore();
    warn.mockRestore();
  });

  it('asks MiConnect for the school_mail scope', async () => {
    invokeMock.mockResolvedValue({ outcome: 'completed' });
    await startOidcLogin('/chat');
    const url = new URL((invokeMock.mock.calls[0]![1] as { url: string }).url);
    expect(url.searchParams.get('scope')?.split(' ')).toContain('school_mail');
  });

  it('the mail activation is the ordinary sign-in, asking for school_mail and coming back', async () => {
    invokeMock.mockResolvedValue({ outcome: 'completed' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await startSchoolMailActivation('/mail');
    const url = new URL((invokeMock.mock.calls[0]![1] as { url: string }).url);
    expect(url.searchParams.get('scope')?.split(' ')).toContain('school_mail');
    expect(localStorage.getItem('canari_oidc_return')).toBe('/mail');
    // Its callback is the one every sign-in takes: it keeps the address.
    await signIn({
      access_token: 'h.e30.s',
      id_token: idToken(),
      school_mail: 'jane.doe@etu.emse.fr',
      user: { id: 'user-1' },
    });
    expect(await schoolMailAddress()).toBe('jane.doe@etu.emse.fr');
    log.mockRestore();
  });

  it('goes to /login at once, without waiting for the end-session sheet to close', async () => {
    // The plugin answers when the sheet GOES (iOS): a sign-out that awaited it would sit behind it.
    await signIn({ access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-1' } });
    invokeMock.mockReturnValue(new Promise(() => {}));

    await leaveSignedOut();

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(gotoMock).toHaveBeenCalledWith('/login', { replace: true });
  });

  it('a sign-in over a sheet still up: the superseded sheet answers `cancelled`, the sign-in its own', async () => {
    // The plugin answers the EARLIER invoke `cancelled` when a second sheet replaces it; that answer
    // belongs to the sign-out (only logged) and must not be read as the sign-in's.
    await signIn({ access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-1' } });
    const endSession = deferred<unknown>();
    const authorize = deferred<unknown>();
    invokeMock.mockReturnValueOnce(endSession.promise).mockReturnValueOnce(authorize.promise);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await leaveSignedOut();
    let started: string | null = null;
    const login = startOidcLogin('/chat').then((s) => (started = s));
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));

    endSession.resolve({ outcome: 'cancelled' });
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toBeNull();

    authorize.resolve({ outcome: 'completed' });
    await login;
    expect(started).toBe('completed');
    log.mockRestore();
  });

  it('still completes the Canari sign-out when the in-app browser cannot open', async () => {
    await signIn({ access_token: 'h.e30.s', id_token: idToken(), user: { id: 'user-1' } });
    invokeMock.mockRejectedValue(new Error('no activity'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await leaveSignedOut();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('its session is NOT ended'));
    expect(gotoMock).toHaveBeenCalledWith('/login', { replace: true });
    warn.mockRestore();
  });

  it('a sign-out somebody chose revokes the session AND ends MiConnect with the kept id_token', async () => {
    // WP-T5: this was a slice of `auth.ts`'s source looking for `await leaveSignedOut()` inside
    // `signOutByChoice`; the chosen sign-out is run here instead, end to end.
    const { signOutByChoice } = await import('$lib/stores/auth');
    const token = idToken();
    await signIn({ access_token: 'h.e30.s', id_token: token, user: { id: 'user-1' } });
    const fetchMock = vi.fn((_url: RequestInfo | URL) =>
      Promise.resolve(new Response(null, { status: 204 }))
    );
    vi.stubGlobal('fetch', fetchMock);

    await signOutByChoice();

    expect(fetchMock.mock.calls.map(([url]) => String(url)).join(' ')).toContain('/auth/logout');
    // The sign-out also empties the cache's `share_out/` (the decrypted file the last share out
    // left there), in either mobile app erases a share INTO Canari (`incomingShareSignOut`: the
    // epoch first, then the claim) and the share sheet's suggested conversations (`clearShareTargets`,
    // both phones since lot S5 on iOS) and what the message notifications handed the system
    // (`clear_conversation_shortcuts`, both phones since the iPhone's communication notifications,
    // with the erase it owes on disk: `notification_shortcuts_erase_owed`, and its settle);
    // every OTHER native call is the one that ends MiConnect.
    const shareOut = 'plugin:gallery|discard_shared_out';
    const suggestions = 'plugin:gallery|clear_share_targets';
    const conversations = 'plugin:gallery|clear_conversation_shortcuts';
    const shareIn = ['advance_share_epoch', 'read_and_clear_pending_share'];
    const owedErase = ['notification_shortcuts_erase_owed', 'settle_notification_shortcuts_erase'];
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === shareOut)).toHaveLength(1);
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === suggestions)).toHaveLength(1);
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === conversations)).toHaveLength(1);
    expect(
      invokeMock.mock.calls.map(([cmd]) => cmd).filter((cmd) => shareIn.includes(cmd))
    ).toEqual(shareIn);
    const ending = invokeMock.mock.calls.filter(
      ([cmd]) =>
        cmd !== shareOut &&
        cmd !== suggestions &&
        cmd !== conversations &&
        !shareIn.includes(cmd) &&
        !owedErase.includes(cmd)
    );
    expect(ending).toHaveLength(1);
    const url = new URL((ending[0]![1] as { url: string }).url);
    expect(url.searchParams.get('id_token_hint')).toBe(token);
    expect(gotoMock).toHaveBeenCalledWith('/login', { replace: true });
    vi.unstubAllGlobals();
  });

  it('a chosen sign-out with mails owed on the device says how many FIRST; cancelled, nothing ends', async () => {
    const { signOutByChoice } = await import('$lib/stores/auth');
    const { confirmStore, resolveConfirm } = await import('$lib/stores/confirm.svelte');
    const { ACCOUNT_KEY } = await import('$lib/utils/accountLocalKeys');
    // Two sends and one action owed by the mail outbox (sealed entries; only their keys are read) -
    // one send another account's: the sign-out erases every account's, so it counts every one.
    localStorage.setItem(ACCOUNT_KEY.mailOutbox('user-1', '000000000001:send:a'), 'x');
    localStorage.setItem(ACCOUNT_KEY.mailOutbox('user-1', '000000000002:act:b'), 'x');
    localStorage.setItem(ACCOUNT_KEY.mailOutbox('user-2', '000000000003:send:c'), 'x');
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);

    const cancelled = signOutByChoice();
    await vi.waitFor(() => expect(confirmStore.pending).not.toBeNull());
    expect(confirmStore.pending!.message).toContain('2');
    resolveConfirm(false);
    await cancelled;
    expect(fetchMock).not.toHaveBeenCalled();
    expect(gotoMock).not.toHaveBeenCalled();
    expect(localStorage.getItem(ACCOUNT_KEY.mailOutbox('user-1', '000000000001:send:a'))).toBe('x');

    const confirmed = signOutByChoice();
    await vi.waitFor(() => expect(confirmStore.pending).not.toBeNull());
    resolveConfirm(true);
    await confirmed;
    expect(gotoMock).toHaveBeenCalledWith('/login', { replace: true });
    // Chosen: the user store's sweep (mocked here) erases the owed mail, every account's.
    const { clearUserLocally } = await import('$lib/stores/user');
    expect(vi.mocked(clearUserLocally).mock.calls.at(-1)?.[0]?.keepOwedMail).toBeFalsy();
    vi.unstubAllGlobals();
  });

  it('a chosen sign-out that fails is logged as an error and told to the user, never swallowed', async () => {
    const { signOutByChoice } = await import('$lib/stores/auth');
    const { toastStore } = await import('$lib/stores/toast.svelte');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
    );
    gotoMock.mockRejectedValue(new Error('router gone'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await signOutByChoice();

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('sign-out the user chose failed'),
      expect.any(Error)
    );
    expect(toastStore.toasts.at(-1)?.type).toBe('error');
    vi.unstubAllGlobals();
  });
});

describe('a sign-in refused while the account is being erased', () => {
  it('shows the localised reason, not the server text, and says why in the log', async () => {
    const { m } = await import('$lib/paraglide/messages');
    localStorage.setItem('canari_oidc_state', 'st');
    // core-service's ForbiddenException body: the code is what the client keys on.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ code: 'ACCOUNT_ERASURE_PENDING', message: 'server text' }),
            { status: 403 }
          )
      )
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(handleOidcCallback('code', 'st')).rejects.toThrow(
      m.auth_account_erasure_pending()
    );
    expect(warn).toHaveBeenCalledWith('[auth] sign-in refused: account erasure pending');
    warn.mockRestore();
  });
});

/**
 * WHY A SOURCE TEST (WP-T5: keep). These are the CALL SITES: five controls in components no unit
 * test mounts (a navbar, a settings panel, two gate overlays, the session shell) and one that must
 * NOT call it. What each one runs is driven above; which one a control reaches for is a statement
 * in its markup, which mounting the whole component to press one button would assert through mocks.
 */
describe('which sign-outs end MiConnect', () => {
  const src = (p: string) => readFileSync(resolvePath(__dirname, '..', '..', p), 'utf8');

  it('the one guarded sign-out every chosen control uses goes through signOutByChoice', () => {
    const text = src('lib/stores/guardedSignOut.svelte.ts');
    expect(text).toContain('signOutByChoice()');
    expect(text).not.toContain('leaveSignedOut');
  });

  it.each([
    'lib/components/navigation/Navbar.svelte',
    'routes/dashboard/+page.svelte',
    'lib/components/settings/SettingsHub.svelte',
  ])('%s - a sign-out somebody chose - goes through the guarded sign-out', (file) => {
    const text = src(file);
    expect(text).toContain('createGuardedSignOut(');
    expect(text).not.toContain('leaveSignedOut');
  });

  it.each([
    'lib/components/settings/SettingsDangerZone.svelte',
    'lib/components/shared/PlatformGateOverlay.svelte',
    'lib/components/shared/IdentitySplitOverlay.svelte',
  ])('%s - a sign-out somebody chose - leaves through it', (file) => {
    const text = src(file);
    expect(text).toContain('await leaveSignedOut()');
    expect(text).not.toContain("goto(resolve('/login')");
  });

  it('the PIN gate sign-out leaves through it, the dead-session logout does NOT', () => {
    const text = src('lib/components/layout/ChatBackgroundService.svelte');
    const body = (name: string) => {
      const start = text.indexOf(`async function ${name}(`);
      expect(start, `${name} not found`).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf('\n  }\n', start));
    };
    expect(body('handlePinSignOut')).toContain('await leaveSignedOut()');
    // Nobody chose to leave MiConnect there, and its cookie is what makes the sign-in one tap...
    const expired = body('handleSessionExpired');
    expect(expired).not.toContain('leaveSignedOut()');
    // ...EXCEPT a passing computer's ending, which leaves through its identity providers INSTEAD of
    // /login (P1, 2026-12-04): the exit is `leaveEndedSession`, inside `endExpiredSessionAndLeave`, driven
    // in revokedDeviceReset.test.ts and signOutDuringLogin.test.ts.
    expect(expired).toContain('endExpiredSessionAndLeave({');
    expect(expired).toContain('leavePassing: () => leaveAfterPassingEnding()');
    expect(expired).toMatch(/goToLogin: \(\) => void goto\(resolve\(internalPath\(loginPath\)\)/);
  });

  it('the PIN gate answers ANY failure of a passing ending by leaving at once, before its own states', () => {
    // The decision (`leaveAfterPassingEnding`) is driven in revokedDeviceReset.test.ts and
    // passingLeave.test.ts; what is pinned here is that the gate asks it FIRST and stops there.
    const text = src('lib/components/layout/ChatBackgroundService.svelte');
    const start = text.indexOf('function applyPinFailure(');
    expect(start).toBeGreaterThan(-1);
    const head = text.slice(start, text.indexOf('const removedNotice', start));
    expect(head).toMatch(/if \(leaveAfterPassingEnding\(\)\) \{[\s\S]*?return;\s*\}/);
  });
});

describe("a passing leave is never decided by Canari's own backend (review of #4438)", () => {
  beforeEach(() => {
    mobile.value = false;
    gotoMock.mockReset().mockResolvedValue(undefined);
    connectivity.reset();
    localStorage.clear();
  });

  it('the backend unreachable: an ordinary sign-out stays local, a PASSING one still sends the document to MiConnect', async () => {
    const { PASSING_LEAVE_KEY, owePassingLeave } = await import('$lib/stores/passingLeave');
    const navigations: string[] = [];
    vi.stubGlobal('location', {
      origin: 'https://canari.example',
      href: 'https://canari.example/chat',
      assign: (url: string) => navigations.push(url),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    connectivity.notifyServerUnreachable('test: core-service does not answer');
    expect(connectivity.isOffline).toBe(true);
    localStorage.setItem('canari_oidc_id_token', idToken());
    owePassingLeave();

    await leaveSignedOut();

    expect(navigations).toHaveLength(1);
    const url = new URL(navigations[0]!);
    expect(url.pathname).toBe('/application/o/canari/end-session/');
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('https://canari.example/login');
    expect(gotoMock).not.toHaveBeenCalled();
    // Still owed until MiConnect comes back: an error page here is retried by the next load.
    expect(localStorage.getItem(PASSING_LEAVE_KEY)).not.toBeNull();
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('MiConnect session NOT ended'));
    vi.unstubAllGlobals();
    warn.mockRestore();
  });

  it('in the phone or desktop app nothing is sent: a passing sign-in is a web-only thing', async () => {
    const { PASSING_LEAVE_KEY, owePassingLeave, passingLeaveOwed } =
      await import('$lib/stores/passingLeave');
    const navigations: string[] = [];
    vi.stubGlobal('location', {
      origin: 'tauri://localhost',
      href: 'tauri://localhost/chat',
      assign: (url: string) => navigations.push(url),
    });
    localStorage.setItem('canari_oidc_id_token', idToken());
    owePassingLeave();
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      // A marker found there is never sent, nor holds the sign-in button...
      expect(leaveAfterPassingEnding(new URL('tauri://localhost/chat'))).toBe(false);
      expect(navigations).toEqual([]);
      expect(passingLeaveOwed()).toBe(false);
      // ...and none is ever written there, which would hold the sign-in disabled for good.
      localStorage.removeItem(PASSING_LEAVE_KEY);
      owePassingLeave();
      expect(localStorage.getItem(PASSING_LEAVE_KEY)).toBeNull();
      expect(error).toHaveBeenCalledWith(expect.stringContaining('installed app'));
    } finally {
      delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
      error.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
