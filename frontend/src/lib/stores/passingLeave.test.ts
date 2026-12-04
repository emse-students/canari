// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OIDC_ID_TOKEN_KEY,
  PASSING_LEAVE_KEY,
  PASSING_NOTICE_KEY,
  SCHOOL_CAS_LOGOUT_URL,
  carryPassingNotice,
  continueOwedPassingLeave,
  forgetOwedPassingLeave,
  onPassingLeaveOwed,
  owePassingLeave,
  passingLeaveEntriesToKeep,
  passingLeaveOwed,
  planPassingLeave,
  startNewPageForTests,
  takeCarriedPassingNotice,
} from './passingLeave';

/**
 * THE SIGN-OUT A PASSING COMPUTER OWES ITS IDENTITY PROVIDERS IS DURABLE STATE (review of #4438).
 *
 * The first fix held the id_token in page memory: a tab closed between the reset and the leave lost
 * the only copy, and MiConnect was never ended. The school CAS was never ended at all. These tests
 * pin the chain - MiConnect's end-session, its return proven by the state it appends, then the CAS
 * logout - and that every step is decided from what `localStorage` holds, never from the page.
 */

const ISSUER = 'https://auth.example/application/o/canari/';
const ID_TOKEN = `h.${btoa(JSON.stringify({ iss: ISSUER, sub: 'alice' })).replace(/=+$/, '')}.s`;
const LOGIN = 'https://canari.example/login';

function owedState(): string {
  return (JSON.parse(localStorage.getItem(PASSING_LEAVE_KEY)!) as { state: string }).state;
}

/** Runs the leave as the app does, recording where the document went and what the store held then. */
function leave(arrivedAt: string | null) {
  // Each call is a new load of the site.
  startNewPageForTests();
  const went: { url: string; owed: boolean; token: string | null }[] = [];
  const left = continueOwedPassingLeave({
    authentikBase: 'https://auth.example',
    loginUrl: LOGIN,
    arrivedAt: arrivedAt ? new URL(arrivedAt) : null,
    navigate: (url) =>
      went.push({
        url,
        owed: localStorage.getItem(PASSING_LEAVE_KEY) !== null,
        token: localStorage.getItem(OIDC_ID_TOKEN_KEY),
      }),
  });
  return { left, went };
}

beforeEach(() => {
  startNewPageForTests();
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the chain of one passing leave', () => {
  it('first MiConnect, with the hint, the /login return and the leave state - nothing removed yet', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();

    const { left, went } = leave(null);

    expect(left).toBe(true);
    const url = new URL(went[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}end-session/`);
    expect(url.searchParams.get('id_token_hint')).toBe(ID_TOKEN);
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe(LOGIN);
    expect(url.searchParams.get('state')).toBe(owedState());
    // If the page never reaches MiConnect, the next load must find everything to send it again.
    expect(went[0]).toMatchObject({ owed: true, token: ID_TOKEN });
  });

  it('then, back on /login with that state, the school CAS - the marker and the token gone BEFORE it', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();

    const { went } = leave(`${LOGIN}?state=${owedState()}`);

    expect(went).toEqual([{ url: SCHOOL_CAS_LOGOUT_URL, owed: false, token: null }]);
    expect(passingLeaveOwed()).toBe(false);
    // Nothing further owed: the next load goes its usual way.
    expect(leave(LOGIN).left).toBe(false);
  });

  it('a return that does not carry the state proves nothing: MiConnect is asked again', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();

    const { went } = leave(`${LOGIN}?state=somebody-else`);

    expect(new URL(went[0]!.url).pathname).toBe('/application/o/canari/end-session/');
    expect(passingLeaveOwed()).toBe(true);
  });

  it("navigates whatever Canari's own backend answers: the plan asks no network", () => {
    // `planPassingLeave` takes no connectivity input at all - asserted on its signature's use here:
    // the same inputs give the same hop, the backend unreachable or not.
    const step = planPassingLeave({
      owedState: 's',
      sent: false,
      idToken: ID_TOKEN,
      authentikBase: 'https://auth.example',
      loginUrl: LOGIN,
      arrivedAt: null,
    });
    expect(step.kind).toBe('miconnect');
  });

  it('with no id_token, MiConnect is still signed out, without a return, and the gap is accused', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    owePassingLeave();

    const { went } = leave(null);

    expect(went[0]!.url).toBe('https://auth.example/flows/-/default/invalidation/');
    expect(passingLeaveOwed()).toBe(false);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('school CAS session is NOT ended'));
  });

  it('never trusts the hint to an issuer on another origin', () => {
    expect(
      planPassingLeave({
        owedState: 's',
        sent: false,
        idToken: `h.${btoa(JSON.stringify({ iss: 'https://evil.example/x/' }))}.s`,
        authentikBase: 'https://auth.example',
        loginUrl: LOGIN,
        arrivedAt: null,
      })
    ).toMatchObject({ kind: 'miconnect-no-return', reason: 'foreign-issuer' });
  });

  it('nothing owed: nothing done', () => {
    expect(leave(LOGIN)).toEqual({ left: false, went: [] });
  });
});

describe('an owed leave always ends, whatever MiConnect answers (review of #4438)', () => {
  /** The first load: MiConnect's leg sent, the marker stamped `sent` before the navigation. */
  function firstLoad(): void {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();
    const { went } = leave(null);
    expect(new URL(went[0]!.url).pathname).toBe('/application/o/canari/end-session/');
    expect(JSON.parse(localStorage.getItem(PASSING_LEAVE_KEY)!)).toMatchObject({ sent: true });
  }

  it.each([
    [
      'a 400 (hint refused: bad signature, rotated key, wrong issuer) - the person comes back to the site',
      'https://canari.example/',
    ],
    ['a 400 (return address refused) - the person types /login', LOGIN],
    [
      'an empty 200 (a flow plan pending in the MiConnect session) - the person reloads the chat',
      'https://canari.example/chat',
    ],
    ['a network failure - the next opening of the site', null],
    ['a return with ANOTHER state', `${LOGIN}?state=not-this-leave`],
  ])('%s: the next load ends it without a return, marker and token gone', (_case, arrivedAt) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    firstLoad();

    const { left, went } = leave(arrivedAt);

    expect(left).toBe(true);
    expect(went).toEqual([
      { url: 'https://auth.example/flows/-/default/invalidation/', owed: false, token: null },
    ]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('never-returned'));
    // And the load after that is an ordinary one: the sign-in is usable again.
    expect(leave(arrivedAt).left).toBe(false);
    expect(passingLeaveOwed()).toBe(false);
  });

  it('a PLANTED marker with a forged token cannot brick the browser: it ends within two loads', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(PASSING_LEAVE_KEY, JSON.stringify({ state: 'planted' }));
    localStorage.setItem(OIDC_ID_TOKEN_KEY, `${ID_TOKEN.slice(0, -1)}X`);

    expect(leave(null).left).toBe(true);
    expect(leave(null).left).toBe(true);
    expect(leave(null).left).toBe(false);
    expect(passingLeaveOwed()).toBe(false);
  });

  it('the state that DOES come back after a sent leg still goes on to the CAS', () => {
    firstLoad();
    const state = owedState();
    expect(leave(`${LOGIN}?state=${state}`).went[0]!.url).toBe(SCHOOL_CAS_LOGOUT_URL);
  });

  it('ONE hop per page: a second seam of the same page sends nothing (it would replace MiConnect)', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();
    const went: string[] = [];
    const deps = {
      authentikBase: 'https://auth.example',
      loginUrl: LOGIN,
      arrivedAt: null,
      navigate: (url: string) => went.push(url),
    };
    expect(continueOwedPassingLeave(deps)).toBe(true);
    expect(continueOwedPassingLeave(deps)).toBe(true);
    expect(went).toHaveLength(1);
    expect(new URL(went[0]!).pathname).toBe('/application/o/canari/end-session/');
  });

  it('a build naming no MiConnect forgets the leave AND the token', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();
    const left = continueOwedPassingLeave({
      authentikBase: '',
      loginUrl: LOGIN,
      arrivedAt: null,
      navigate: () => {},
    });
    expect(left).toBe(false);
    expect(passingLeaveOwed()).toBe(false);
    expect(localStorage.getItem(OIDC_ID_TOKEN_KEY)).toBeNull();
  });
});

describe('what keeps the leave alive', () => {
  it('a second ending while one is owed KEEPS the first state (it may be on its way to MiConnect)', () => {
    owePassingLeave();
    const first = owedState();
    owePassingLeave();
    expect(owedState()).toBe(first);
  });

  it("the factory wipe's allowlist: the marker and the token while owed, nothing otherwise", () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    expect(passingLeaveEntriesToKeep()).toEqual([]);
    owePassingLeave();
    expect(new Map(passingLeaveEntriesToKeep())).toEqual(
      new Map([
        [PASSING_LEAVE_KEY, localStorage.getItem(PASSING_LEAVE_KEY)!],
        [OIDC_ID_TOKEN_KEY, ID_TOKEN],
      ])
    );
  });

  it('a new sign-in supersedes an owed leave', () => {
    owePassingLeave();
    forgetOwedPassingLeave();
    expect(passingLeaveOwed()).toBe(false);
  });

  it('an owed leave that cannot be recorded never throws into the reset', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    });
    try {
      expect(() => owePassingLeave()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not be recorded'));
  });

  it('a navigation that throws leaves the marker, so the next load retries', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();
    expect(() =>
      continueOwedPassingLeave({
        authentikBase: 'https://auth.example',
        loginUrl: LOGIN,
        arrivedAt: null,
        navigate: () => {
          throw new Error('blocked');
        },
      })
    ).toThrow('blocked');
    expect(passingLeaveOwed()).toBe(true);
    expect(localStorage.getItem(OIDC_ID_TOKEN_KEY)).toBe(ID_TOKEN);
  });

  it('tells the page each time a leave is recorded (the sign-in button waits on it)', () => {
    const seen = vi.fn();
    const off = onPassingLeaveOwed(seen);
    owePassingLeave();
    off();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('carries the refusal sentence to /login once, in this tab', () => {
    carryPassingNotice('visitor-refused');
    expect(sessionStorage.getItem(PASSING_NOTICE_KEY)).toBe('visitor-refused');
    expect(takeCarriedPassingNotice()).toBe('visitor-refused');
    expect(takeCarriedPassingNotice()).toBeNull();
  });
});

describe('the school CAS logout is the CAS the identity provider signs in with', () => {
  it("has the origin of the CAS source's authorization URL in the blueprint", () => {
    const blueprint = readFileSync(
      join(process.cwd(), '..', 'infrastructure', 'authentik', 'blueprints', '30-sources.yaml'),
      'utf8'
    );
    const authorize = /authorization_url: "(https:\/\/[^"]+\/cas\/oidc\/oidcAuthorize)"/.exec(
      blueprint
    );
    expect(authorize).not.toBeNull();
    const cas = new URL(authorize![1]!);
    expect(new URL(SCHOOL_CAS_LOGOUT_URL).origin).toBe(cas.origin);
    expect(new URL(SCHOOL_CAS_LOGOUT_URL).pathname).toBe('/cas/logout');
  });
});
