// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MOBILE_APP_PROTOCOL,
  OIDC_MOBILE_HTTPS_REDIRECT_URI,
} from '$lib/mobile/appSiteAssociation';
import { processAppLinks } from './appLinkRouter';

const goto = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ appendLog: vi.fn() }));
const closePayerPage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('$lib/utils/paymentPage', () => ({ closePayerPage }));

/** A promise the test resolves by hand: the router's first navigation settling. */
function gate() {
  let open: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { ready, open };
}

/**
 * A COLD-START TAP ON A PAGE LINK WAITS FOR THE ROUTER (owner's Android log, 2026-11-25): the link
 * arrived before the first navigation settled, `goto` threw on SvelteKit's null current URL, and the
 * tap on an admin notification landed nowhere. Every branch waits for the same signal.
 */
describe('processAppLinks waits for the router before it navigates', () => {
  beforeEach(() => {
    goto.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('a page link delivered before the router is ready navigates once it is ready', async () => {
    const { ready, open } = gate();
    processAppLinks([`${MOBILE_APP_PROTOCOL}//admin-agenda`], ready);
    // Nothing navigates while the first navigation is still running, however long it takes.
    await new Promise((r) => setTimeout(r, 0));
    expect(goto).not.toHaveBeenCalled();
    open();
    await vi.waitFor(() => expect(goto).toHaveBeenCalledTimes(1));
    expect(goto).toHaveBeenCalledWith('/admin/agenda');
  });

  it('a page link delivered once the router is ready navigates at once, exactly once', async () => {
    processAppLinks([`${MOBILE_APP_PROTOCOL}//notifications`], Promise.resolve());
    await vi.waitFor(() => expect(goto).toHaveBeenCalledTimes(1));
    expect(goto).toHaveBeenCalledWith('/notifications');
  });
});

/**
 * THE SIGN-IN CALLBACK MUST NOT DEPEND ON THE ENGINE'S URL PARSER. A WebView older than Chromium
 * ~125 (124 on the Android 15 emulator image, measured) parses no host for a non-special scheme:
 * `new URL('fr.emse.canari://callback/x')` gives host "" and pathname `//callback/x`. The stub below
 * is that engine; our scheme must route the same under it, in every spelling (Android 15's stock
 * Chrome also hands the callback over with three slashes).
 */
describe('processAppLinks routes our own scheme without the engine URL parser', () => {
  const RealURL = URL;
  beforeEach(() => {
    goto.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'URL',
      class OldEngineUrl extends RealURL {
        constructor(input: string | URL, base?: string | URL) {
          const text = String(input);
          super(text.startsWith(MOBILE_APP_PROTOCOL) ? `${MOBILE_APP_PROTOCOL}opaque` : text, base);
          const rest = text.slice(MOBILE_APP_PROTOCOL.length);
          const q = rest.indexOf('?');
          Object.defineProperties(this, {
            host: { value: '' },
            pathname: { value: q < 0 ? rest : rest.slice(0, q) },
            search: { value: q < 0 ? '' : rest.slice(q) },
            searchParams: { value: new URLSearchParams(q < 0 ? '' : rest.slice(q)) },
            href: { value: text },
          });
        }
      }
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    `${MOBILE_APP_PROTOCOL}//callback`,
    `${MOBILE_APP_PROTOCOL}///callback`,
    `${MOBILE_APP_PROTOCOL}//callback/`,
    `${MOBILE_APP_PROTOCOL}//callback/x`,
    `${MOBILE_APP_PROTOCOL}///callback/x`,
  ])('the callback %s reaches /auth/callback with code and state', async (base) => {
    const sep = base.includes('?') ? '&' : '?';
    processAppLinks([`${base}${sep}code=abc&state=xyz`], Promise.resolve());
    await vi.waitFor(() => expect(goto).toHaveBeenCalledTimes(1));
    expect(goto).toHaveBeenCalledWith('/auth/callback?code=abc&state=xyz');
  });

  it('an unknown name opens the notifications, in either spelling', async () => {
    processAppLinks(
      [`${MOBILE_APP_PROTOCOL}//nowhere-we-know`, `${MOBILE_APP_PROTOCOL}///nowhere-we-know`],
      Promise.resolve()
    );
    await vi.waitFor(() => expect(goto).toHaveBeenCalledTimes(2));
    expect(goto).toHaveBeenNthCalledWith(1, '/notifications');
    expect(goto).toHaveBeenNthCalledWith(2, '/notifications');
  });

  it('a page link still routes under that engine', async () => {
    processAppLinks([`${MOBILE_APP_PROTOCOL}//post/p1`], Promise.resolve());
    await vi.waitFor(() => expect(goto).toHaveBeenCalledWith('/posts/p1'));
  });
});

/**
 * THE PAYER'S SHEET IS CLOSED BY THE PAYMENT'S OWN RETURN (iOS keeps it over the app after its
 * redirect to our scheme): the `payment/...` deep link asks the in-app payer page to close.
 */
describe('processAppLinks closes the in-app payer page on the payment return', () => {
  beforeEach(() => {
    goto.mockClear();
    closePayerPage.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('a payment success link closes the payer page and still lands on the form result', async () => {
    processAppLinks(
      [`${MOBILE_APP_PROTOCOL}//payment/success?submission_id=s1`],
      Promise.resolve()
    );
    await vi.waitFor(() => expect(goto).toHaveBeenCalledTimes(1));
    expect(closePayerPage).toHaveBeenCalledTimes(1);
    expect(goto).toHaveBeenCalledWith('/forms/success?submission_id=s1');
  });

  it('a page link does not touch the payer page', async () => {
    processAppLinks([`${MOBILE_APP_PROTOCOL}//notifications`], Promise.resolve());
    await vi.waitFor(() => expect(goto).toHaveBeenCalledTimes(1));
    expect(closePayerPage).not.toHaveBeenCalled();
  });
});

describe('processAppLinks takes the https sign-in return as the callback', () => {
  beforeEach(() => {
    goto.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('routes the code to /auth/callback, and logs no parameter', async () => {
    const log = vi.spyOn(console, 'log');
    processAppLinks([`${OIDC_MOBILE_HTTPS_REDIRECT_URI}?code=c-1&state=s-1`], Promise.resolve());
    await vi.waitFor(() => expect(goto).toHaveBeenCalledTimes(1));
    expect(goto).toHaveBeenCalledWith('/auth/callback?code=c-1&state=s-1');
    expect(JSON.stringify(log.mock.calls)).not.toContain('c-1');
  });
});
