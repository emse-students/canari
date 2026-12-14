// @vitest-environment happy-dom
import {
  DEFAULT_PUBLIC_APP_ORIGIN,
  canonicalPublicAppOrigin,
  inAppPathFromHref,
  inAppPathFromPublicUrl,
  isPublicAppUrl,
  publicAppLinkLabel,
  publicAppUrl,
} from './publicAppUrl';
import { setLocale } from '$lib/paraglide/runtime';
import { siteOrigin } from '$lib/seo/site';
import { sourceFiles } from '../../test/sourceTree';

describe('publicAppUrl', () => {
  // Expected labels are French, so the locale is PINNED rather than inherited: the resolution
  // order ends in `preferredLanguage`, and happy-dom prefers English - which made these
  // assertions depend on a dependency's default instead of on the code.
  beforeEach(() => setLocale('fr', { reload: false }));

  // AND `VITE_FRONTEND_URL` IS PINNED FOR EXACTLY THE SAME REASON, since 2026-09-03.
  // `publicAppOrigin()` prefers that variable over everything else, and these assertions are about
  // the FALLBACK - what the app does when it has no configured origin. The variable is empty on a
  // CI runner and NOT empty on a developer's machine any more: the local estate writes
  // `frontend/.env` with `VITE_FRONTEND_URL` naming the estate's own origin, so three of these went red on
  // every local run while staying green in CI. A test whose verdict depends on which machine ran
  // it is one people learn to ignore, which is the only thing worse than not having it.
  beforeEach(() => vi.stubEnv('VITE_FRONTEND_URL', ''));
  afterEach(() => vi.unstubAllEnvs());

  // The restore is in a `finally` because it used to sit after the assertion: when this test went
  // red, `window.location` stayed a plain object with no `href`, and the next two tests failed with
  // `null` for a reason that had nothing to do with them. A test that poisons its neighbours on
  // failure hides the one defect it did find.
  it('uses the canonical origin on the Tauri WebView', () => {
    const prior = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...prior, origin: 'https://tauri.localhost' },
    });
    try {
      expect(publicAppUrl('/posts/abc')).toBe('https://canari.emse.fr/posts/abc');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: prior });
    }
  });

  it('detects canari-emse.fr links', () => {
    expect(isPublicAppUrl('https://canari-emse.fr/forms/x')).toBe(true);
    expect(isPublicAppUrl('https://example.com/posts/x')).toBe(false);
  });

  it('also detects canari.emse.fr links, claimed additively for phase 2', () => {
    expect(isPublicAppUrl('https://canari.emse.fr/forms/x')).toBe(true);
    expect(inAppPathFromPublicUrl('https://canari.emse.fr/posts/abc')).toBe('/posts/abc');
  });

  it('treats a sibling subdomain as an external site, text and href untouched', () => {
    const archive = 'https://archives.canari-emse.fr/s/memoires-des-mines/item/16';
    expect(isPublicAppUrl(archive)).toBe(false);
    expect(inAppPathFromPublicUrl(archive)).toBeNull();
    expect(inAppPathFromHref(archive)).toBeNull();
    expect(publicAppLinkLabel(archive)).toBeNull();
    expect(isPublicAppUrl('https://archives.canari.emse.fr/x')).toBe(false);
    expect(isPublicAppUrl('https://cercle.canari-emse.fr/x')).toBe(false);
  });

  it('treats lookalike hosts as external', () => {
    expect(isPublicAppUrl('https://canari.emse.fr.evil.example/posts/x')).toBe(false);
    expect(isPublicAppUrl('https://evilcanari-emse.fr/posts/x')).toBe(false);
    expect(isPublicAppUrl('https://evil.canari-emse.fr.example/posts/x')).toBe(false);
  });

  it('keeps the dev estate host in-app only when this build advertises it', () => {
    expect(isPublicAppUrl('https://dev.canari-emse.fr/posts/x')).toBe(false);
    vi.stubEnv('VITE_FRONTEND_URL', 'https://dev.canari-emse.fr');
    expect(isPublicAppUrl('https://dev.canari-emse.fr/posts/x')).toBe(true);
    expect(inAppPathFromPublicUrl('https://dev.canari-emse.fr/posts/x')).toBe('/posts/x');
  });

  it('maps public URLs to in-app paths', () => {
    expect(inAppPathFromPublicUrl('https://canari-emse.fr/posts/abc?q=1')).toBe('/posts/abc?q=1');
    expect(inAppPathFromPublicUrl('https://canari-emse.fr/post/legacy')).toBe('/posts/legacy');
    expect(inAppPathFromPublicUrl('https://evil.com/posts/x')).toBeNull();
  });

  it('maps relative paths to in-app routes', () => {
    expect(inAppPathFromHref('/forms/xyz')).toBe('/forms/xyz');
    expect(inAppPathFromHref('/dashboard')).toBe('/dashboard');
    expect(inAppPathFromHref('/admin/platform')).toBe('/admin/platform');
    expect(inAppPathFromHref('/c/join/abc-token')).toBe('/c/join/abc-token');
    expect(inAppPathFromHref('/g/join/xyz-token')).toBe('/g/join/xyz-token');
  });

  it('keeps every non-backend Canari path in-app (no duplicate tab)', () => {
    expect(inAppPathFromHref('/settings')).toBe('/settings');
    expect(inAppPathFromHref('/lists/abc')).toBe('/lists/abc');
    expect(inAppPathFromHref('/legal/cgu')).toBe('/legal/cgu');
    // Formerly returned null (allowlist miss); the denylist now keeps it in-app.
    expect(inAppPathFromHref('/unknown')).toBe('/unknown');
    expect(inAppPathFromPublicUrl('https://canari-emse.fr/settings')).toBe('/settings');
  });

  it('never swallows backend endpoints into in-app navigation', () => {
    expect(inAppPathFromHref('/api/version')).toBeNull();
    expect(inAppPathFromPublicUrl('https://canari-emse.fr/api/version')).toBeNull();
    expect(inAppPathFromHref('/.well-known/assetlinks.json')).toBeNull();
  });

  it('maps public dashboard URLs without swallowing navigation', () => {
    expect(inAppPathFromPublicUrl('https://canari-emse.fr/dashboard')).toBe('/dashboard');
    expect(inAppPathFromPublicUrl('https://canari-emse.fr/admin/moderation')).toBe(
      '/admin/moderation'
    );
  });

  it('labels in-app links for the chat UI', () => {
    expect(publicAppLinkLabel('https://canari-emse.fr/posts/abc')).toBe('Publication');
    expect(publicAppLinkLabel('https://canari-emse.fr/c/join/tok123')).toBe(
      'Invitation communauté'
    );
    expect(publicAppLinkLabel('https://canari-emse.fr/g/join/tok456')).toBe(
      'Invitation discussion'
    );
    expect(publicAppLinkLabel('https://example.com/x')).toBeNull();
    // The route-label table names the page (owner, 2026-12-13); an unlisted route stays generic.
    expect(publicAppLinkLabel('https://canari.emse.fr/bookings')).toBe('Réservations');
    expect(publicAppLinkLabel('https://canari.emse.fr/events/42')).toBe('Événements');
    expect(publicAppLinkLabel('https://canari.emse.fr/games')).toBe('Lien');
    // The bare section routes match the table too.
    expect(publicAppLinkLabel('https://canari.emse.fr/posts')).toBe('Publication');
    expect(publicAppLinkLabel('https://canari.emse.fr/forms')).toBe('Formulaire');
    expect(publicAppLinkLabel('https://canari.emse.fr/f')).toBe('Formulaire');
  });

  it('names the destination without naming the app', () => {
    // Every surface showing this label sits next to the Canari badge, so a label
    // carrying the brand printed it twice ("ACCUEIL CANARI" over "Accueil Canari").
    expect(publicAppLinkLabel('https://canari-emse.fr/')).toBe('Accueil');
    for (const path of ['/', '/chat', '/calendar', '/posts/abc', '/unknown']) {
      expect(publicAppLinkLabel(`https://canari-emse.fr${path}`)).not.toContain('Canari');
    }
  });
});

describe('the canonical origin a build advertises', () => {
  beforeEach(() => vi.stubEnv('VITE_FRONTEND_URL', ''));

  it('is the baked origin, the canonical name in place of the legacy apex, the canonical name when nothing is baked', () => {
    vi.stubEnv('VITE_FRONTEND_URL', 'https://dev.canari-emse.fr/');
    expect(canonicalPublicAppOrigin()).toBe('https://dev.canari-emse.fr');
    vi.stubEnv('VITE_FRONTEND_URL', 'https://canari-emse.fr');
    expect(canonicalPublicAppOrigin()).toBe(DEFAULT_PUBLIC_APP_ORIGIN);
    vi.stubEnv('VITE_FRONTEND_URL', '');
    expect(canonicalPublicAppOrigin()).toBe(DEFAULT_PUBLIC_APP_ORIGIN);
  });

  it('is the one rule behind share links and canonical tags', () => {
    for (const baked of [
      'https://dev.canari-emse.fr',
      'https://canari-emse.fr',
      'https://canari.emse.fr',
    ]) {
      vi.stubEnv('VITE_FRONTEND_URL', baked);
      expect(siteOrigin()).toBe(canonicalPublicAppOrigin());
      expect(publicAppUrl('/x')).toBe(`${canonicalPublicAppOrigin()}/x`);
    }
  });

  it('keeps the production names in this module: no other source reads the two constants', () => {
    // A bundler inlines an imported string constant into its consumer's chunk, so a constant read
    // elsewhere puts a production origin in a chunk the test rig cannot tell from a request target.
    const files = sourceFiles({
      under: ['src'],
      extensions: ['ts', 'js', 'svelte'],
      tests: 'exclude',
    });
    expect(files.length).toBeGreaterThan(100);
    const readers = files
      .filter(({ path }) => !path.endsWith('lib/utils/publicAppUrl.ts'))
      .filter(({ text }) => /\b(DEFAULT|LEGACY)_PUBLIC_APP_ORIGIN\b/.test(text))
      .map(({ path }) => path);
    expect(readers).toEqual([]);
  });
});
