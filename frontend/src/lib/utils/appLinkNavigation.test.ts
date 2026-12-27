// @vitest-environment happy-dom
import {
  historyEvidenceLine,
  navigateInAppFromHref,
  openClaimedAppLink,
} from './appLinkNavigation';

const goto = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('$app/navigation', () => ({ goto }));

beforeEach(() => goto.mockClear());

describe('openClaimedAppLink', () => {
  it('opens a claimed Canari page in the app', async () => {
    expect(openClaimedAppLink('https://canari.emse.fr/posts/abc?x=1')).toBe(true);
    await vi.waitFor(() => expect(goto).toHaveBeenCalledWith('/posts/abc?x=1', {}));
  });

  it('keeps an invite link fragment, the admission proof the join page reads (section 25)', async () => {
    expect(openClaimedAppLink('https://canari.emse.fr/c/join/tok#AAAAF2Nhbg-_x')).toBe(true);
    await vi.waitFor(() => expect(goto).toHaveBeenCalledWith('/c/join/tok#AAAAF2Nhbg-_x', {}));
  });

  it('loads a Canari page this build does not have as a document', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    // A link to a page added after this app was built. In the phone apps the document load restarts
    // the same embedded build, which ends on its own 404 page; on the web the server answers.
    expect(openClaimedAppLink('https://canari.emse.fr/posts/abc/a-newer-tab')).toBe(true);
    await vi.waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        new URL('/posts/abc/a-newer-tab', window.location.href).href
      )
    );
    expect(goto).not.toHaveBeenCalled();
    assign.mockRestore();
  });

  it('refuses what an App Link could never have delivered', () => {
    // `fr.emse.canari://open?url=` is a URL anyone can write: it must not reach more than a link.
    expect(openClaimedAppLink('https://canari.emse.fr/auth/callback?code=1&state=2')).toBe(false);
    expect(openClaimedAppLink('https://canari.emse.fr/admin/users')).toBe(false);
    expect(openClaimedAppLink('https://example.com/posts/abc')).toBe(false);
    expect(openClaimedAppLink('/posts/abc')).toBe(false);
    expect(openClaimedAppLink('')).toBe(false);
    expect(goto).not.toHaveBeenCalled();
  });
});

describe('the history evidence line of an in-app push', () => {
  it('names both lengths and the activation state', () => {
    expect(historyEvidenceLine(2, 3, true)).toBe(
      '[appLink] history length 2 -> 3, user activation at the click: true'
    );
    expect(historyEvidenceLine(2, 2, undefined)).toContain('user activation at the click: unknown');
  });

  it('is logged after the push with the length before and after it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const before = history.length;
    goto.mockImplementationOnce(async () => {
      history.pushState({}, '', '/calendar');
    });
    expect(await navigateInAppFromHref('/calendar')).toBe(true);
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines).toContain(
      `[appLink] history length ${before} -> ${before + 1}, user activation at the click: unknown`
    );
    log.mockRestore();
  });
});
