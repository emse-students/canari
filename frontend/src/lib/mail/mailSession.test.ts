// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeZimbra, zimbraBody, zimbraFault, type FakeZimbraRequest } from '../../test/mailFakes';
import { gateStorage, holdStorageForKeyChange } from '$lib/db/deviceKeyGate';
import type { IStorage } from '$lib/db/types';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { MailError } from './mailErrors';
import { MailTransportError } from './transport';
import { MailSession, type MailContext, type MailSessionState, type MailSoap } from './mailSession';
import { readRememberedMailPassword, rememberMailPassword } from './sealedMailPassword';
import { ZimbraSoapClient } from './soapClient';
import { getFolderRequest } from './zimbraRequests';

/**
 * THE MAIL SESSION (D6, D7, D8): sign-in, the remembered password, the renewal driven by the
 * server's answer - exactly once for every call that saw the same token end - the epoch that keeps a
 * sign-out from being undone by an await in flight, and the erasure of an account that is gone.
 */

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const OTHER_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
const USER = 'canari-user-1';
const ADDRESS = 'ada.lovelace@etu.emse.fr';
const GOOD = 'right-password';

/** A mailbox that issues tokens for {@link GOOD}, answers GetInfo and GetFolder while they live. */
function mailbox() {
  const live = new Set<string>();
  let issued = 0;
  /** Codes to answer the next AuthRequests with, in order, instead of a token. */
  const authFaults: string[] = [];
  /** A code GetInfo answers with, when set. */
  let infoFault: string | null = null;
  /** A code every other token-carrying call answers with, when set. */
  let callFault: string | null = null;
  const zimbra = new FakeZimbra((r: FakeZimbraRequest) => {
    const soap = r.soap!;
    if (soap.name === 'AuthRequest') {
      const fault = authFaults.shift();
      if (fault) return zimbraFault(fault);
      const password = (soap.element.password as { _content: string })._content;
      if (password !== GOOD) return zimbraFault('account.AUTH_FAILED');
      const token = `token-${++issued}`;
      live.add(token);
      return zimbraBody({
        AuthResponse: { authToken: [{ _content: token }], lifetime: 172800000 },
      });
    }
    if (soap.name === 'EndSessionRequest') {
      live.delete(soap.token!);
      return zimbraBody({ EndSessionResponse: {} });
    }
    if (soap.name === 'GetInfoRequest' && infoFault) return zimbraFault(infoFault);
    if (soap.name !== 'GetInfoRequest' && callFault) return zimbraFault(callFault);
    if (!soap.token || !live.has(soap.token)) return zimbraFault('service.AUTH_EXPIRED');
    if (soap.name === 'GetInfoRequest') {
      return zimbraBody({
        GetInfoResponse: {
          name: ADDRESS,
          attrs: { _attrs: { displayName: 'Ada', zimbraMailAlias: 'ada@emse.fr' } },
        },
      });
    }
    return zimbraBody({ GetFolderResponse: { folder: [{ id: '1', folder: [] }] } });
  });
  return {
    zimbra,
    authFaults,
    expireAll: () => live.clear(),
    failInfoWith: (code: string | null) => (infoFault = code),
    failCallsWith: (code: string | null) => (callFault = code),
    authCount: () => zimbra.soapNames.filter((n) => n === 'AuthRequest').length,
    ended: () =>
      zimbra.requests.filter((r) => r.soap?.name === 'EndSessionRequest').map((r) => r.soap!.token),
  };
}

interface Options {
  key?: string | null;
  address?: string | null;
  /** The last MiConnect sign-in said the account can never have a school address (D10). */
  never?: boolean;
  soap?: (real: MailSoap) => MailSoap;
  store?: Storage;
}

function session(server: ReturnType<typeof mailbox>, options: Options = {}) {
  let key = options.key === undefined ? KEY : options.key;
  let address = options.address === undefined ? ADDRESS : options.address;
  const context: MailContext = {
    userId: USER,
    deviceKey: () => key,
    mailAddress: async () => address,
    noSchoolAddress: async () => options.never === true,
  };
  const real = new ZimbraSoapClient(server.zimbra.openStream);
  const s = new MailSession(options.soap ? options.soap(real) : real, context, options.store);
  const states: MailSessionState['kind'][] = [];
  s.onState((state) => states.push(state.kind));
  return {
    s,
    states,
    lock: () => (key = null),
    unlock: () => (key = KEY),
    becomes: (next: string | null) => (address = next),
  };
}

/** A SOAP client whose answer to `name` waits until the test releases it. */
function holding(name: string) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  const wrap = (real: MailSoap): MailSoap => ({
    call: async (body, token) => {
      const answer = await real.call(body, token);
      if (name in body) {
        reached();
        await gate;
      }
      return answer;
    },
    exchange: (request) => real.exchange(request),
    close: () => real.close(),
    restart: (reason) => real.restart(reason),
  });
  return { wrap, arrived, release };
}

beforeEach(() => localStorage.clear());

describe('MailSession.signIn', () => {
  it('signs in to the address given, normalised, holds the token in memory only, remembers nothing unticked', async () => {
    const server = mailbox();
    const { s } = session(server);
    expect(await s.eligibility()).toBe('eligible');
    const account = await s.signIn(' Ada.Lovelace@ETU.emse.fr ', GOOD, false);
    expect(account).toEqual({ address: ADDRESS, displayName: 'Ada', aliases: ['ada@emse.fr'] });
    expect(s.state).toMatchObject({ kind: 'ready', remembered: false });
    expect(server.zimbra.soapNames).toEqual(['AuthRequest', 'GetInfoRequest']);
    const auth = server.zimbra.requests[0].soap!.element as { account: { _content: string } };
    expect(auth.account._content).toBe(ADDRESS);
    expect(localStorage.length).toBe(0);
  });

  it('refuses an address off the eligible domains before any byte is sent (D1)', async () => {
    const server = mailbox();
    const { s } = session(server, { address: 'ada@gmail.com' });
    expect(await s.eligibility()).toBe('not_eligible');
    await expect(s.signIn('ada@gmail.com', GOOD, true)).rejects.toMatchObject({
      kind: 'not_eligible',
    });
    expect(server.zimbra.requests).toHaveLength(0);
  });

  it('an identity with no address: D1 is unknown, and a TYPED school address signs in (owner, 2026-11-29)', async () => {
    const server = mailbox();
    const { s } = session(server, { address: null });
    expect(await s.eligibility()).toBe('unknown');
    await expect(s.signIn(ADDRESS, GOOD, true)).resolves.toMatchObject({ address: ADDRESS });
    const auth = server.zimbra.requests[0].soap!.element as { account: { _content: string } };
    expect(auth.account._content).toBe(ADDRESS);
  });

  it('an account that can NEVER have a school address is not_eligible before any sign-in (D10)', async () => {
    // The fact the sign-in stored, not the absence of an address: that alone stays `unknown` (above).
    const { s } = session(mailbox(), { address: null, never: true });
    expect(await s.eligibility()).toBe('not_eligible');
    // An address the device holds decides first: the two facts are never both written.
    const held = session(mailbox(), { never: true });
    expect(await held.s.eligibility()).toBe('eligible');
  });

  it('a remembered mailbox counts as a known address: eligible with no claim, resume owed until decided (owner, 2026-12-08)', async () => {
    await rememberMailPassword(USER, KEY, { account: ADDRESS, password: GOOD });
    const { s, states } = session(mailbox(), { address: null });
    expect(await s.eligibility()).toBe('eligible');
    // Signed out with a password remembered: the resume is owed, so no screen draws the form.
    expect(s.resumeOwed).toBe(true);
    await expect(s.resume()).resolves.toBe(true);
    expect(s.resumeOwed).toBe(false);
    expect(states.at(-1)).toBe('ready');
  });

  it('a remembered mailbox off the school domains is not a known school address', async () => {
    await rememberMailPassword(USER, KEY, { account: 'jane@example.org', password: GOOD });
    const { s } = session(mailbox(), { address: null });
    expect(await s.eligibility()).toBe('unknown');
  });

  it('nothing remembered: unknown stays unknown and no resume is owed (the form may be drawn)', async () => {
    const { s } = session(mailbox(), { address: null });
    expect(await s.eligibility()).toBe('unknown');
    expect(s.resumeOwed).toBe(false);
  });

  it('a refused remembered password ends the owed resume: it is forgotten and the form may show', async () => {
    await rememberMailPassword(USER, KEY, { account: ADDRESS, password: 'stale-password' });
    const { s } = session(mailbox());
    expect(s.resumeOwed).toBe(true);
    await expect(s.resume()).rejects.toMatchObject({ kind: 'bad_credentials' });
    expect(s.resumeOwed).toBe(false);
    expect(s.state.kind).toBe('needs_password');
  });

  it('types a wrong password as bad_credentials, and keeps nothing', async () => {
    const server = mailbox();
    const { s } = session(server);
    await expect(s.signIn(ADDRESS, 'wrong', true)).rejects.toMatchObject({
      name: 'MailError',
      kind: 'bad_credentials',
      code: 'account.AUTH_FAILED',
    });
    expect(s.state.kind).toBe('signed_out');
    expect(localStorage.length).toBe(0);
  });

  it('logs the fault code a refused AuthRequest was answered, without the address or password', async () => {
    const server = mailbox();
    const { s } = session(server);
    const info = vi.spyOn(Log, 'i');
    await expect(s.signIn(ADDRESS, 'wrong', true)).rejects.toMatchObject({
      kind: 'bad_credentials',
    });
    const lines = info.mock.calls.map(([, line]) => String(line));
    expect(lines).toContain('the AuthRequest was answered account.AUTH_FAILED (bad_credentials)');
    expect(lines.some((l) => l.includes(ADDRESS) || l.includes('wrong'))).toBe(false);
  });

  it('remembers the password SEALED under the device key, never in the clear (D6)', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    const raw = localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))!;
    expect(raw).toBeTruthy();
    expect(raw).not.toContain(GOOD);
    expect(raw).not.toContain(ADDRESS);
    expect(await readRememberedMailPassword(USER, KEY)).toEqual({
      kind: 'opened',
      remembered: { account: ADDRESS, password: GOOD },
    });
    expect((await readRememberedMailPassword(USER, OTHER_KEY)).kind).toBe('unopenable');
  });

  it('an unticked sign-in forgets a password remembered before', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    await s.signIn(ADDRESS, GOOD, false);
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
  });

  it('a sign-in over a live session ends the session it replaces on the server', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, false);
    await s.signIn(ADDRESS, GOOD, false);
    await vi.waitFor(() => expect(server.ended()).toEqual(['token-1']));
    await s.call(getFolderRequest());
    expect(server.zimbra.requests.at(-1)!.soap!.token).toBe('token-2');
  });

  it('does not remember while the device key is not held, and says so in the state', async () => {
    const server = mailbox();
    const { s } = session(server, { key: null });
    await s.signIn(ADDRESS, GOOD, true);
    expect(s.state).toMatchObject({ kind: 'ready', remembered: false });
    expect(localStorage.length).toBe(0);
  });

  it('a password that cannot be stored still ends ready, typed remembered: false - never half open', async () => {
    const server = mailbox();
    const failing: Storage = {
      get length() {
        return localStorage.length;
      },
      clear: () => localStorage.clear(),
      key: (i) => localStorage.key(i),
      getItem: (k) => localStorage.getItem(k),
      removeItem: (k) => localStorage.removeItem(k),
      setItem: () => {
        throw new Error('quota');
      },
    };
    const { s } = session(server, { store: failing });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(s.signIn(ADDRESS, GOOD, true)).resolves.toMatchObject({ address: ADDRESS });
    warn.mockRestore();
    expect(s.state).toMatchObject({ kind: 'ready', remembered: false });
    await s.call(getFolderRequest());
  });
});

describe('MailSession and a sign-out in flight (the epoch)', () => {
  it('a sign-out while a renewal AuthRequest is out: the new token is ended, never installed', async () => {
    const server = mailbox();
    const hold = holding('AuthRequest');
    const { s } = session(server, { soap: hold.wrap });
    // The first sign-in also goes through the wrapper: let it pass.
    const signingIn = s.signIn(ADDRESS, GOOD, true);
    await hold.arrived;
    hold.release();
    await signingIn;

    const second = holding('AuthRequest');
    const { s: renewing } = session(server, { soap: second.wrap });
    await rememberMailPassword(USER, KEY, { account: ADDRESS, password: GOOD });
    const resumed = renewing.resume();
    await second.arrived;
    await renewing.signOut();
    second.release();
    await expect(resumed).rejects.toMatchObject({ kind: 'not_signed_in' });
    expect(renewing.state.kind).toBe('signed_out');
    await expect(renewing.call(getFolderRequest())).rejects.toMatchObject({
      kind: 'not_signed_in',
    });
    // token-1 was the first session's; the renewal brought token-2 back after the sign-out.
    expect(server.ended()).toContain('token-2');
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
  });

  it('a sign-out while a sign-in AuthRequest is out: nothing installed, nothing remembered', async () => {
    const server = mailbox();
    const hold = holding('AuthRequest');
    const { s } = session(server, { soap: hold.wrap });
    const signingIn = s.signIn(ADDRESS, GOOD, true);
    await hold.arrived;
    await s.signOut();
    hold.release();
    await expect(signingIn).rejects.toMatchObject({ kind: 'not_signed_in' });
    expect(s.state.kind).toBe('signed_out');
    expect(server.ended()).toEqual(['token-1']);
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
  });

  /**
   * Signs `s` out the moment `authenticate` logs its success - AFTER its own last epoch check and
   * BEFORE the caller's continuation, which runs a microtask later: the exact window the caller's
   * own re-check closes. Deterministic: driven by the log line, never by a timer.
   */
  function signOutRightAfterAuthenticate(s: MailSession): () => void {
    let armed = true;
    const real = Log.d;
    const spy = vi.spyOn(Log, 'd').mockImplementation((tag, message, ...rest) => {
      real(tag, message, ...rest);
      if (armed && message === 'authenticated') {
        armed = false;
        void s.signOut();
      }
    });
    return () => spy.mockRestore();
  }

  it('a sign-out between authenticate and the sign-in installing its token: ended, never installed', async () => {
    const server = mailbox();
    const { s } = session(server);
    const restore = signOutRightAfterAuthenticate(s);
    try {
      await expect(s.signIn(ADDRESS, GOOD, false)).rejects.toMatchObject({ kind: 'not_signed_in' });
    } finally {
      restore();
    }
    expect(s.state.kind).toBe('signed_out');
    expect(server.ended()).toContain('token-1');
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'not_signed_in' });
  });

  it('a sign-out between authenticate and the renewal installing its token: ended, never installed', async () => {
    const server = mailbox();
    const { s } = session(server);
    await rememberMailPassword(USER, KEY, { account: ADDRESS, password: GOOD });
    const restore = signOutRightAfterAuthenticate(s);
    try {
      await expect(s.resume()).rejects.toMatchObject({ kind: 'not_signed_in' });
    } finally {
      restore();
    }
    expect(s.state.kind).toBe('signed_out');
    expect(server.ended()).toContain('token-1');
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'not_signed_in' });
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
  });

  it('a sign-out while the remembered write waits behind the device-key gate: not written back', async () => {
    const keyA = btoa(String.fromCharCode(...new Uint8Array(32).fill(41)));
    const keyB = btoa(String.fromCharCode(...new Uint8Array(32).fill(42)));
    const server = mailbox();
    const { s } = session(server, { key: keyA });
    const gated = gateStorage({ ping: async () => {} } as unknown as IStorage, USER);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const change = holdStorageForKeyChange(gated, keyA, keyB, () => held);
    const signingIn = s.signIn(ADDRESS, GOOD, true);
    await vi.waitFor(() => expect(server.zimbra.soapNames).toContain('GetInfoRequest'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await s.signOut();
    release();
    await change;
    await expect(signingIn).rejects.toMatchObject({ kind: 'not_signed_in' });
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
    expect(s.state.kind).toBe('signed_out');
  });
});

describe('MailSession renewal (driven by the answer, never a clock)', () => {
  it('renews ONCE from the remembered password for every call that saw the token end', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    server.expireAll();
    const results = await Promise.all([
      s.call(getFolderRequest()),
      s.call(getFolderRequest()),
      s.call(getFolderRequest()),
    ]);
    expect(results).toHaveLength(3);
    expect(server.authCount()).toBe(2);
    expect(s.state.kind).toBe('ready');
    // Each call was refused once with the old token, then sent once with the new one.
    const folderCalls = server.zimbra.requests.filter((r) => r.soap?.name === 'GetFolderRequest');
    expect(folderCalls.map((r) => r.soap!.token)).toEqual([
      'token-1',
      'token-1',
      'token-1',
      'token-2',
      'token-2',
      'token-2',
    ]);
  });

  it('with nothing remembered, asks for the password and renews nothing more', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, false);
    server.expireAll();
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'session_expired' });
    expect(s.state).toEqual({ kind: 'needs_password', account: ADDRESS, reason: 'not_remembered' });
    expect(server.authCount()).toBe(1);
    const sent = server.zimbra.requests.length;
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'session_expired' });
    expect(server.zimbra.requests.length).toBe(sent);
  });

  it('forgets a remembered password the server refuses, and never replays it', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    server.expireAll();
    server.authFaults.push('account.AUTH_FAILED');
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'session_expired' });
    expect(s.state).toEqual({
      kind: 'needs_password',
      account: ADDRESS,
      reason: 'password_refused',
    });
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
    expect(server.authCount()).toBe(2);
  });

  it('a renewal the server failed keeps the old token, so the next call renews again', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    server.expireAll();
    server.authFaults.push('service.FAILURE');
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'server' });
    expect(s.state.kind).toBe('ready');
    await s.call(getFolderRequest());
    expect(server.authCount()).toBe(3);
  });

  it('a session refused again right after its renewal asks for the password, said as such', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    server.failCallsWith('service.AUTH_EXPIRED');
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'session_expired' });
    expect(s.state).toEqual({
      kind: 'needs_password',
      account: ADDRESS,
      reason: 'session_refused',
    });
    expect(server.authCount()).toBe(2);
  });

  it('a locked device asks for the password rather than renewing', async () => {
    const server = mailbox();
    const { s, lock } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    lock();
    server.expireAll();
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'session_expired' });
    expect(s.state).toEqual({ kind: 'needs_password', account: ADDRESS, reason: 'device_locked' });
  });

  it('a call after the key arrived, with the network down, is the network - never an expired session', async () => {
    const server = mailbox();
    const first = session(server);
    await first.s.signIn(ADDRESS, GOOD, true);
    // A cold start offline: the key is not held yet, so the password is asked (`device_locked`).
    const offline = { on: true };
    const { s, lock, unlock } = session(server, {
      soap: (real) => ({
        call: async (body, token) => {
          if (offline.on) throw new MailTransportError('unreachable', 'no network');
          return real.call(body, token);
        },
        exchange: (request) => real.exchange(request),
        close: () => real.close(),
        restart: (reason) => real.restart(reason),
      }),
    });
    lock();
    expect(await s.resume()).toBe(false);
    expect(s.state).toMatchObject({ kind: 'needs_password', reason: 'device_locked' });
    unlock();
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'not_sent' });
    // The network returns: the same call opens the mailbox, no password typed.
    offline.on = false;
    await expect(s.call(getFolderRequest())).resolves.toBeTruthy();
    expect(s.state.kind).toBe('ready');
  });

  it('a locked device with NOTHING remembered says nothing is remembered, not that it is locked', async () => {
    const server = mailbox();
    const { s, lock } = session(server);
    await s.signIn(ADDRESS, GOOD, false);
    lock();
    server.expireAll();
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'session_expired' });
    expect(s.state).toEqual({ kind: 'needs_password', account: ADDRESS, reason: 'not_remembered' });
  });

  it('a cold resume on a locked device with nothing remembered stays signed out', async () => {
    const server = mailbox();
    const { s, lock } = session(server);
    lock();
    expect(await s.resume()).toBe(false);
    expect(s.state.kind).toBe('signed_out');
    expect(server.zimbra.requests).toHaveLength(0);
  });

  it('resume opens the mailbox from the remembered password, and stays signed out without one', async () => {
    const server = mailbox();
    const first = session(server).s;
    expect(await first.resume()).toBe(false);
    expect(first.state.kind).toBe('signed_out');
    await rememberMailPassword(USER, KEY, { account: ADDRESS, password: GOOD });
    const second = session(server).s;
    expect(await second.resume()).toBe(true);
    expect(second.state).toMatchObject({ kind: 'ready', remembered: true });
  });

  it('two resumes at once share ONE renewal', async () => {
    const server = mailbox();
    await rememberMailPassword(USER, KEY, { account: ADDRESS, password: GOOD });
    const { s } = session(server);
    expect(await Promise.all([s.resume(), s.resume()])).toEqual([true, true]);
    expect(server.authCount()).toBe(1);
  });

  it('a remembered password the device key does not open is REMOVED, and asked for', async () => {
    const server = mailbox();
    await rememberMailPassword(USER, OTHER_KEY, { account: ADDRESS, password: GOOD });
    const { s } = session(server);
    expect(await s.resume()).toBe(false);
    expect(s.state).toMatchObject({ kind: 'needs_password', reason: 'remembered_unopenable' });
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
    expect(server.zimbra.requests).toHaveLength(0);
  });

  it('a cold resume signs in to the address stored beside the password, whatever the identity says', async () => {
    const server = mailbox();
    await rememberMailPassword(USER, KEY, { account: ADDRESS, password: GOOD });
    const { s } = session(server, { address: null });
    expect(await s.resume()).toBe(true);
    const auth = server.zimbra.requests[0].soap!.element as { account: { _content: string } };
    expect(auth.account._content).toBe(ADDRESS);
  });

  it('a remembered password for another mailbox than the open session is removed, no byte sent', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    await rememberMailPassword(USER, KEY, { account: 'someone@etu.emse.fr', password: GOOD });
    server.expireAll();
    const before = server.authCount();
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'session_expired' });
    expect(server.authCount()).toBe(before);
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
    expect(s.state).toMatchObject({ kind: 'needs_password', reason: 'not_remembered' });
  });

  it('resume checks the remembered address is eligible before any byte, and removes it', async () => {
    const server = mailbox();
    await rememberMailPassword(USER, KEY, { account: 'ada@gmail.com', password: GOOD });
    const { s } = session(server);
    await expect(s.resume()).rejects.toMatchObject({ kind: 'not_eligible' });
    expect(server.zimbra.requests).toHaveLength(0);
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
  });
});

describe('MailSession and an account the school ended (D8)', () => {
  it('NO_SUCH_ACCOUNT answered to its own sign-in erases the mail data, and only it', async () => {
    const server = mailbox();
    const { s } = session(server);
    localStorage.setItem(ACCOUNT_KEY.backupRecoveryCode(USER), 'kept');
    localStorage.setItem('unrelated', 'kept');
    await s.signIn(ADDRESS, GOOD, true);
    server.expireAll();
    server.failInfoWith('account.NO_SUCH_ACCOUNT');
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'account_closed' });
    expect(s.state).toEqual({ kind: 'closed', account: ADDRESS });
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.backupRecoveryCode(USER))).toBe('kept');
    expect(localStorage.getItem('unrelated')).toBe('kept');
    expect(await s.resume()).toBe(false);
    expect(s.state.kind).toBe('closed');
  });

  it('NO_SUCH_ACCOUNT on any other call names another account: not_found, nothing erased', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    server.failCallsWith('account.NO_SUCH_ACCOUNT');
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'not_found' });
    expect(s.state.kind).toBe('ready');
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).not.toBeNull();
  });

  it('ACCOUNT_INACTIVE (also locked or pending) is unavailable: nothing erased', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    server.failCallsWith('account.ACCOUNT_INACTIVE');
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({
      kind: 'account_unavailable',
    });
    expect(s.state).toEqual({ kind: 'unavailable', account: ADDRESS });
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).not.toBeNull();
    // The next resume tries again, once the school has reactivated it.
    server.failCallsWith(null);
    expect(await s.resume()).toBe(true);
  });

  it('maintenance is temporary: nothing is erased', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    server.failCallsWith('account.MAINTENANCE_MODE');
    await expect(s.call(getFolderRequest())).rejects.toMatchObject({ kind: 'maintenance' });
    expect(s.state.kind).toBe('ready');
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).not.toBeNull();
  });
});

describe('MailSession.rememberedForNativeWatch (lot 4b)', () => {
  it('hands the password over only from a ready, remembered mailbox with the device key held', async () => {
    const server = mailbox();
    const { s, lock } = session(server);
    expect(await s.rememberedForNativeWatch()).toBeNull();
    await s.signIn(ADDRESS, GOOD, false);
    expect(await s.rememberedForNativeWatch()).toBeNull();
    await s.signIn(ADDRESS, GOOD, true);
    expect(await s.rememberedForNativeWatch()).toEqual({ account: ADDRESS, password: GOOD });
    lock();
    expect(await s.rememberedForNativeWatch()).toBeNull();
  });

  it('an ALIAS typed: the seal and the renewal name the CANONICAL mailbox, and the native copy is handed over', async () => {
    const server = mailbox();
    const { s } = session(server);
    const warn = vi.spyOn(Log, 'w');
    await s.signIn('Ada@EMSE.fr', GOOD, true);
    expect(await readRememberedMailPassword(USER, KEY)).toEqual({
      kind: 'opened',
      remembered: { account: ADDRESS, password: GOOD },
    });
    expect(await s.rememberedForNativeWatch()).toEqual({ account: ADDRESS, password: GOOD });
    server.expireAll();
    await s.call(getFolderRequest());
    const renewal = server.zimbra.requests.filter((r) => r.soap?.name === 'AuthRequest').at(-1)!;
    expect((renewal.soap!.element as { account: { _content: string } }).account._content).toBe(
      ADDRESS
    );
    expect(warn.mock.calls.some(([, line]) => String(line).startsWith('ERROR'))).toBe(false);
  });

  it('hands over the canonical address of the open mailbox, never the spelling stored beside the password', async () => {
    const server = mailbox();
    // The address the password was typed for, in another spelling than the server's.
    const { s } = session(server);
    await s.signIn('Ada.Lovelace@ETU.emse.fr', GOOD, true);
    expect(await s.rememberedForNativeWatch()).toEqual({ account: ADDRESS, password: GOOD });
  });
});

describe('MailSession.signOut', () => {
  it('forgets the password and the token before telling the server, then closes', async () => {
    const server = mailbox();
    const { s, states } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    const signedOut = s.signOut();
    // Before the first await: nothing left to renew with.
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).toBeNull();
    expect(s.state.kind).toBe('signed_out');
    await signedOut;
    expect(server.zimbra.soapNames.at(-1)).toBe('EndSessionRequest');
    expect(server.zimbra.streams[0].ended).toBe(true);
    expect(states).toEqual(['ready', 'signed_out']);
    await expect(s.call(getFolderRequest())).rejects.toBeInstanceOf(MailError);
  });

  it('erases the mails being written, so another mailbox never finds them', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    const kept = ACCOUNT_KEY.mailLocalDraft(USER, `${ADDRESS}|new:new`);
    localStorage.setItem(kept, '{}');
    await s.signOut({ keepRemembered: true });
    expect(localStorage.getItem(kept)).not.toBeNull();
    await s.signOut();
    expect(localStorage.getItem(kept)).toBeNull();
  });

  it('keeps the owed mail at an end nobody chose, erases it otherwise, and the device copy both times (D16)', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    const owed = ACCOUNT_KEY.mailOutbox(USER, `${'1'.padStart(12, '0')}:send:x`);
    const copy = ACCOUNT_KEY.mailLocalCopy(USER, 'folders');
    localStorage.setItem(owed, 'sealed');
    localStorage.setItem(copy, 'sealed');
    await s.signOut({ keepOwedMail: true });
    expect(localStorage.getItem(owed)).not.toBeNull();
    expect(localStorage.getItem(copy)).toBeNull();
    await s.signOut();
    expect(localStorage.getItem(owed)).toBeNull();
  });

  it('keeps the remembered password when asked - the server switch turned off (review M-5)', async () => {
    const server = mailbox();
    const { s } = session(server);
    await s.signIn(ADDRESS, GOOD, true);
    await s.signOut({ keepRemembered: true });
    expect(s.state.kind).toBe('signed_out');
    expect(server.zimbra.soapNames.at(-1)).toBe('EndSessionRequest');
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword(USER))).not.toBeNull();
  });
});
