// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALUMNI_SLO_URL,
  OIDC_ID_TOKEN_KEY,
  OIDC_SIGNIN_VIA_ALUMNI_KEY,
  PASSING_LEAVE_ALUMNI_FLOW_SLUG,
  PASSING_LEAVE_FLOW_SLUG,
  PASSING_LEAVE_KEY,
  PASSING_LEG_KEY,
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
import { promptBeforeUnload, resetUnloadPromptsForTests } from '$lib/navigation/unloadPrompt';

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
/** Canari's passing-leave flow: authentik's logout, then the CAS logout (40-authentication.yaml). */
const FLOW = 'https://auth.example/if/flow/canari-passing-leave/';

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
  resetUnloadPromptsForTests();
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
      sentLegs: [],
      tabLeg: null,
      nextLegState: 's',
      idToken: ID_TOKEN,
      authentikBase: 'https://auth.example',
      loginUrl: LOGIN,
      arrivedAt: null,
      viaAlumni: null,
    });
    expect(step.kind).toBe('miconnect');
  });

  it('with no id_token, the passing-leave flow signs out of MiConnect AND the CAS, and the gap is accused', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    owePassingLeave();

    const { went } = leave(null);

    expect(went[0]!.url).toBe(FLOW);
    expect(passingLeaveOwed()).toBe(false);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('WITHOUT a return (no-id-token)'));
  });

  it('never trusts the hint to an issuer on another origin', () => {
    expect(
      planPassingLeave({
        owedState: 's',
        sentLegs: [],
        tabLeg: null,
        nextLegState: 's',
        idToken: `h.${btoa(JSON.stringify({ iss: 'https://evil.example/x/' }))}.s`,
        authentikBase: 'https://auth.example',
        loginUrl: LOGIN,
        arrivedAt: null,
        viaAlumni: null,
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
    expect(JSON.parse(localStorage.getItem(PASSING_LEAVE_KEY)!)).toMatchObject({
      sent: [owedState()],
    });
    expect(sessionStorage.getItem(PASSING_LEG_KEY)).toBe(owedState());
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
    expect(went).toEqual([{ url: FLOW, owed: false, token: null }]);
    expect(sessionStorage.getItem(PASSING_LEG_KEY)).toBeNull();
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

describe('two tabs share the marker, never the proof of a sent leg (review of #4438)', () => {
  // Two documents of one browser: `localStorage` shared, `sessionStorage` each its own. The store
  // stands for both; each tab's `sessionStorage` is swapped in around its loads.
  const tabs = new Map<string, Record<string, string>>();

  /** One load of the site in tab `name`, arriving at `arrivedAt`. */
  function loadIn(name: string, arrivedAt: string | null) {
    sessionStorage.clear();
    for (const [k, v] of Object.entries(tabs.get(name) ?? {})) sessionStorage.setItem(k, v);
    const result = leave(arrivedAt);
    const kept: Record<string, string> = {};
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)!;
      kept[k] = sessionStorage.getItem(k)!;
    }
    tabs.set(name, kept);
    return result;
  }

  /** The state of the end-session request a load sent. */
  function legOf(went: { url: string }[]): string {
    const url = new URL(went[0]!.url);
    expect(url.pathname).toBe('/application/o/canari/end-session/');
    return url.searchParams.get('state')!;
  }

  beforeEach(() => {
    tabs.clear();
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();
  });

  it.each([
    ['A comes back first', ['A', 'B'] as const],
    ['B comes back first', ['B', 'A'] as const],
  ])(
    "tab B loads while A's leg is on its way: B sends its OWN leg, never ends A's - %s, and the CAS is reached",
    (_order, returns) => {
      const a = legOf(loadIn('A', null).went);
      // B: a 401, a revoked frame, another tab's deletion, an in-app navigation - any load.
      const b = loadIn('B', 'https://canari.example/chat');
      const bLeg = legOf(b.went);
      expect(bLeg).not.toBe(a);
      expect(JSON.parse(localStorage.getItem(PASSING_LEAVE_KEY)!)).toMatchObject({
        sent: [a, bLeg],
      });
      const legs = { A: a, B: bLeg };

      const first = loadIn(returns[0], `${LOGIN}?state=${legs[returns[0]]}`);
      const second = loadIn(returns[1], `${LOGIN}?state=${legs[returns[1]]}`);

      expect(first.went).toEqual([{ url: SCHOOL_CAS_LOGOUT_URL, owed: false, token: null }]);
      // The other tab's return finds the leave ended: an ordinary /login.
      expect(second).toEqual({ left: false, went: [] });
      expect(passingLeaveOwed()).toBe(false);
    }
  );

  it("a tab that did not send a leg never concludes another tab's leg never came back", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    legOf(loadIn('A', null).went);

    const b = loadIn('B', LOGIN);

    expect(b.went[0]!.url).not.toBe(FLOW);
    expect(error).not.toHaveBeenCalledWith(expect.stringContaining('never-returned'));
    expect(passingLeaveOwed()).toBe(true);
  });

  it('a DUPLICATED tab (its sessionStorage copied, leg included) ends the leave through the flow, which still ends the CAS', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = legOf(loadIn('A', null).went);
    // The browser's "Duplicate tab" copies sessionStorage: B believes it sent A's leg.
    tabs.set('B', { ...tabs.get('A')! });

    const b = loadIn('B', 'https://canari.example/chat');

    // B cannot tell itself from A: it ends the leave through the flow - authentik's logout, then the
    // CAS logout - so neither provider survives, even though A's return proves nothing any more.
    expect(b.went[0]!.url).toBe(FLOW);
    expect(loadIn('A', `${LOGIN}?state=${a}`)).toEqual({ left: false, went: [] });
    expect(passingLeaveOwed()).toBe(false);
  });

  it('the sending tab CLOSED mid-hop: the next tab sends its own leg, and its next load ends the leave', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    legOf(loadIn('A', null).went);
    tabs.delete('A');

    // A new tab, and its leg refused too (the worst case): two loads, then ordinary.
    legOf(loadIn('C', null).went);
    expect(loadIn('C', 'https://canari.example/').went[0]!.url).toBe(FLOW);
    expect(loadIn('C', null).left).toBe(false);
    expect(passingLeaveOwed()).toBe(false);
  });
});

describe('nothing can keep a page whose hop is under way (review of #4438)', () => {
  const deps = (went: string[], prompted: boolean[]) => ({
    authentikBase: 'https://auth.example',
    loginUrl: LOGIN,
    arrivedAt: null,
    // The browser's departure: its `beforeunload` first, whose prompt any handler may ask for.
    navigate: (url: string) => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      prompted.push(ev.defaultPrevented);
      went.push(url);
    },
  });

  it('an editor with unsaved work raises NO prompt on a passing hop: the document goes', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();
    // An editor with unsaved work, registered as the map editor does.
    const stopAsking = promptBeforeUnload();
    try {
      const before = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(before);
      expect(before.defaultPrevented).toBe(true); // it does ask, ordinarily

      const went: string[] = [];
      const prompted: boolean[] = [];
      expect(continueOwedPassingLeave(deps(went, prompted))).toBe(true);

      expect(prompted).toEqual([false]);
      expect(new URL(went[0]!).pathname).toBe('/application/o/canari/end-session/');
    } finally {
      stopAsking();
    }
  });

  it('a page the back/forward cache brings back after a hop is reloaded (its root load never settled)', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    try {
      localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
      owePassingLeave();
      expect(continueOwedPassingLeave(deps([], []))).toBe(true);

      const shown = new Event('pageshow');
      Object.defineProperty(shown, 'persisted', { value: true });
      window.dispatchEvent(shown);

      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a pageshow that is not a return from the cache changes nothing', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    try {
      localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
      owePassingLeave();
      const went: string[] = [];
      expect(continueOwedPassingLeave(deps(went, []))).toBe(true);

      window.dispatchEvent(new Event('pageshow'));

      expect(reload).not.toHaveBeenCalled();
      expect(continueOwedPassingLeave(deps(went, []))).toBe(true);
      expect(went).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a leg that cannot be recorded ends the leave deterministically (review of #4438)', () => {
  it.each([
    ['sessionStorage refuses the tab leg', 'session'],
    ['localStorage refuses the marker', 'local'],
  ] as const)('%s: the flow, logged at error, and nothing escapes into the page', (_c, which) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();
    const real = which === 'session' ? sessionStorage : localStorage;
    const refusedKey = which === 'session' ? PASSING_LEG_KEY : PASSING_LEAVE_KEY;
    // The same store, refusing that one write (a full quota, a locked-down browser).
    vi.stubGlobal(which === 'session' ? 'sessionStorage' : 'localStorage', {
      getItem: (k: string) => real.getItem(k),
      removeItem: (k: string) => real.removeItem(k),
      setItem: (k: string, v: string) => {
        if (k === refusedKey) throw new DOMException('quota', 'QuotaExceededError');
        real.setItem(k, v);
      },
    });

    let result: ReturnType<typeof leave>;
    try {
      result = leave(null);
    } finally {
      vi.unstubAllGlobals();
    }
    const { left, went } = result;

    expect(left).toBe(true);
    expect(went).toEqual([{ url: FLOW, owed: false, token: null }]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('cannot be recorded'));
    expect(sessionStorage.getItem(PASSING_LEG_KEY)).toBeNull();
  });
});

describe("the passing-leave flow is the blueprint's", () => {
  it('its slug is bound to the authentik logout then a redirect to the CAS logout', () => {
    const blueprint = readFileSync(
      join(process.cwd(), '..', 'infrastructure/authentik/blueprints/40-authentication.yaml'),
      'utf8'
    );
    expect(blueprint).toContain(`slug: "${PASSING_LEAVE_FLOW_SLUG}"`);
    expect(blueprint).toContain(`target_static: "${SCHOOL_CAS_LOGOUT_URL}"`);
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
    // The page never left: an editor's unsaved work may ask again.
    const stopAsking = promptBeforeUnload();
    try {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    } finally {
      stopAsking();
    }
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

describe('the last hop follows the source THIS sign-in came through', () => {
  const ALUMNI_FLOW = `https://auth.example/if/flow/${PASSING_LEAVE_ALUMNI_FLOW_SLUG}/`;

  it('the owed marker carries the source, read before the reset erases it', () => {
    localStorage.setItem(OIDC_SIGNIN_VIA_ALUMNI_KEY, 'yes');
    owePassingLeave();
    expect(JSON.parse(localStorage.getItem(PASSING_LEAVE_KEY)!)).toMatchObject({ viaAlumni: true });
    localStorage.clear();
    localStorage.setItem(OIDC_SIGNIN_VIA_ALUMNI_KEY, 'no');
    owePassingLeave();
    expect(JSON.parse(localStorage.getItem(PASSING_LEAVE_KEY)!)).toMatchObject({
      viaAlumni: false,
    });
  });

  it('an unknown source is accused and leaves no guess in the marker', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    owePassingLeave();
    expect(JSON.parse(localStorage.getItem(PASSING_LEAVE_KEY)!)).not.toHaveProperty('viaAlumni');
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('source of this sign-in is unknown')
    );
  });

  it('an Alumni sign-in returning from MiConnect ends on the Alumni single logout', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    localStorage.setItem(OIDC_SIGNIN_VIA_ALUMNI_KEY, 'yes');
    owePassingLeave();
    const { went } = leave(`${LOGIN}?state=${owedState()}`);
    expect(went).toEqual([{ url: ALUMNI_SLO_URL, owed: false, token: null }]);
  });

  it('a CAS sign-in keeps the CAS hop', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    localStorage.setItem(OIDC_SIGNIN_VIA_ALUMNI_KEY, 'no');
    owePassingLeave();
    const { went } = leave(`${LOGIN}?state=${owedState()}`);
    expect(went[0]!.url).toBe(SCHOOL_CAS_LOGOUT_URL);
  });

  it('an unknown source ends on the CAS hop, never on a guess', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    owePassingLeave();
    const { went } = leave(`${LOGIN}?state=${owedState()}`);
    expect(went[0]!.url).toBe(SCHOOL_CAS_LOGOUT_URL);
  });

  it('with no id_token, an Alumni sign-in goes through the Alumni passing-leave flow', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(OIDC_SIGNIN_VIA_ALUMNI_KEY, 'yes');
    owePassingLeave();
    const { went } = leave(null);
    expect(went[0]!.url).toBe(ALUMNI_FLOW);
  });

  it('the source survives the marker being rewritten as sent', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    localStorage.setItem(OIDC_SIGNIN_VIA_ALUMNI_KEY, 'yes');
    owePassingLeave();
    leave(null);
    expect(JSON.parse(localStorage.getItem(PASSING_LEAVE_KEY)!)).toMatchObject({
      viaAlumni: true,
      sent: [owedState()],
    });
  });

  it('the finished leave removes the source entry', () => {
    localStorage.setItem(OIDC_ID_TOKEN_KEY, ID_TOKEN);
    localStorage.setItem(OIDC_SIGNIN_VIA_ALUMNI_KEY, 'yes');
    owePassingLeave();
    leave(`${LOGIN}?state=${owedState()}`);
    expect(localStorage.getItem(OIDC_SIGNIN_VIA_ALUMNI_KEY)).toBeNull();
  });

  it("the Alumni single logout is the origin of the Alumni source's own sso_url", () => {
    const yaml = readFileSync(
      join(process.cwd(), '..', 'infrastructure', 'authentik', 'blueprints', '30-sources.yaml'),
      'utf-8'
    );
    const sso = /sso_url:\s*"([^"]+)"/.exec(yaml)?.[1];
    expect(sso).toBeDefined();
    expect(new URL(ALUMNI_SLO_URL).origin).toBe(new URL(sso!).origin);
  });
});
