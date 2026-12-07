// @vitest-environment happy-dom
/**
 * The phone-web login pushes the app: the store badges sit ABOVE the sign-in button, and the
 * passing-computer promise is short (owner, 2026-12-07: two lines at most).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';

vi.mock('svelte/transition', () => ({ fade: () => ({}), slide: () => ({}) }));

const { default: LoginForm } = await import('./LoginForm.svelte');

let app: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (app) void unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render(props: { showStoreBadges: boolean; offerVisitor?: boolean }): void {
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(LoginForm, {
    target,
    props: {
      isLoggingIn: false,
      loginError: '',
      biometricAvailable: false,
      onLogin: () => {},
      onPasswordLogin: () => {},
      ...props,
    },
  });
  flushSync();
}

describe('LoginForm store badges', () => {
  it('shows both badges above the sign-in button on a phone web visit', () => {
    render({ showStoreBadges: true });
    const badges = document.querySelector('[data-store-badges]');
    expect(badges).not.toBeNull();
    expect(badges?.querySelectorAll('a[href][target="_blank"]')).toHaveLength(2);
    const signIn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === m.auth_sign_in()
    );
    expect(signIn).toBeDefined();
    expect(
      badges!.compareDocumentPosition(signIn!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('shows no badge when the page is not phone-sized web (desktop or native app)', () => {
    render({ showStoreBadges: false });
    expect(document.querySelector('[data-store-badges]')).toBeNull();
  });

  it('keeps the passing-computer promise to one short sentence', () => {
    render({ showStoreBadges: false, offerVisitor: true });
    expect(document.body.textContent).toContain(m.auth_visitor_hint());
    expect(m.auth_visitor_hint().length).toBeLessThanOrEqual(80);
    expect(document.querySelector('[data-visitor-alumni-hint]')).toBeNull();
  });
});
