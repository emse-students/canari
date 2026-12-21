/// <reference types="jest" />

import { TAURI_WEBVIEW_ORIGINS } from '../cors-origins';
import {
  BODY_TRANSPORT_ORIGINS,
  isPreGuardNativeRefresh,
  REFRESH_HEADER,
  THIRD_PARTY_SHELL_ORIGINS,
  usesBodyRefreshTransport,
} from './refresh-transport';

/**
 * Which clients carry their refresh credential themselves.
 *
 * The list is tiny and every entry is a decision, so each one is named individually below: a test
 * that loops over the list under test passes just as happily when an entry is added to it, and an
 * entry added here hands a refresh token to a new population.
 */
describe('the refresh transport', () => {
  it('is the body/header for the custom-scheme WebView origin (iOS, macOS, Linux)', () => {
    // WKWebView refuses the third-party class through ITP and publishes no opt-in.
    expect(usesBodyRefreshTransport('tauri://localhost')).toBe(true);
  });

  it('is the body/header for Android and Windows too - the production origin is an ordered pair (2026-12-21)', () => {
    // A cookie belongs to ONE host. Production is `canari.emse.fr` then `canari-emse.fr`; a session
    // whose only credential is the first name's cookie is signed out by the first refresh sent to
    // the second. The credential a client holds and sends does not depend on the host.
    expect(usesBodyRefreshTransport('http://tauri.localhost')).toBe(true);
    expect(usesBodyRefreshTransport('https://tauri.localhost')).toBe(true);
  });

  it('is the cookie for the web, where HttpOnly is a real protection and the origin never changes', () => {
    expect(usesBodyRefreshTransport('https://canari.emse.fr')).toBe(false);
    expect(usesBodyRefreshTransport('https://canari-emse.fr')).toBe(false);
    expect(usesBodyRefreshTransport('http://localhost:5173')).toBe(false);
  });

  it('is the cookie when there is no Origin at all', () => {
    // Answering otherwise would hand a refresh token in the body to anything that omits the header.
    expect(usesBodyRefreshTransport(undefined)).toBe(false);
    expect(usesBodyRefreshTransport('')).toBe(false);
  });

  it('is not granted by a lookalike origin', () => {
    expect(usesBodyRefreshTransport('tauri://localhost.evil.com')).toBe(false);
    expect(usesBodyRefreshTransport('tauri://evil')).toBe(false);
    expect(usesBodyRefreshTransport('https://tauri.localhost.evil.com')).toBe(false);
    expect(usesBodyRefreshTransport('http://tauri.localhost.evil.com')).toBe(false);
    expect(usesBodyRefreshTransport('http://tauri.localhost:9999')).toBe(false);
  });

  it('names exactly one engine-bound origin and two shell ones, so growing either is deliberate', () => {
    expect(BODY_TRANSPORT_ORIGINS).toHaveLength(1);
    expect(THIRD_PARTY_SHELL_ORIGINS).toHaveLength(2);
  });

  it('only names origins CORS already allows - a refused origin never reaches this decision', () => {
    for (const origin of [...BODY_TRANSPORT_ORIGINS, ...THIRD_PARTY_SHELL_ORIGINS]) {
      expect(TAURI_WEBVIEW_ORIGINS as readonly string[]).toContain(origin);
    }
  });

  it('carries the credential in a lowercase header name, as Express reads them', () => {
    expect(REFRESH_HEADER).toBe(REFRESH_HEADER.toLowerCase());
  });
});

describe('isPreGuardNativeRefresh', () => {
  const IOS = 'tauri://localhost';
  const ANDROID = 'http://tauri.localhost';

  it('treats a build before the launch guard, or one that states no version, as the known old behaviour', () => {
    expect(isPreGuardNativeRefresh(IOS, '1.8.3')).toBe(true);
    expect(isPreGuardNativeRefresh(IOS, '1.8.5')).toBe(true);
    expect(isPreGuardNativeRefresh(IOS, undefined)).toBe(true);
    expect(isPreGuardNativeRefresh(IOS, '  ')).toBe(true);
  });

  it('keeps a current build a defect, the guard first pre-release included', () => {
    expect(isPreGuardNativeRefresh(IOS, '1.8.6-alpha.1')).toBe(false);
    expect(isPreGuardNativeRefresh(IOS, '1.8.7')).toBe(false);
    expect(isPreGuardNativeRefresh(IOS, '1.9.0-alpha.5')).toBe(false);
  });

  it('never excuses a broken stamp: 0.0.0 or an unparseable version is a current build gone wrong', () => {
    expect(isPreGuardNativeRefresh(IOS, '0.0.0')).toBe(false);
    expect(isPreGuardNativeRefresh(IOS, 'dev')).toBe(false);
  });

  it('never excuses the cookie path, whatever the version: an empty jar is its own witness', () => {
    expect(isPreGuardNativeRefresh(ANDROID, '1.8.3')).toBe(false);
    expect(isPreGuardNativeRefresh(undefined, '1.8.3')).toBe(false);
  });
});
