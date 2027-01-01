import {
  ADDRESSED_HISTORY_CAPABILITY,
  JOIN_ASK_CAPABILITY,
  PRESENCE_PUSH_CAPABILITY,
  gatewaySocketUrl,
} from './frameDelivery';
import { getClientAppVersion } from '$lib/utils/appVersion';
import webMlsService from '$lib/services/WebMlsService.ts?raw';
import tauriMlsService from '$lib/services/TauriMlsService.ts?raw';

/**
 * Step A, rule 6 (docs/wiki/protocols/history-answer-addressing.md): a socket that does not declare
 * the capability makes its whole device unaddressable, and the gateway's edge filter drops an
 * addressed frame on it. A socket opener that forgot `caps=` would therefore silently turn history
 * answers off for every device it runs on - so both openers build their URL through ONE function.
 */
describe('the gateway socket URL', () => {
  it('declares the addressed-history, join-ask and presence-push capabilities, and no retired one, with or without a token', () => {
    for (const token of [undefined, 'tok']) {
      const { url } = gatewaySocketUrl('wss://example.test', 'device 1', token);
      const query = new URL(url).searchParams;

      expect(query.get('device_id')).toBe('device 1');
      expect(query.get('caps')?.split(',')).toEqual([
        ADDRESSED_HISTORY_CAPABILITY,
        JOIN_ASK_CAPABILITY,
        PRESENCE_PUSH_CAPABILITY,
      ]);
      expect(query.get('token')).toBe(token ?? null);
    }
  });

  it('declares its platform and version for the anonymous census, and nothing that names a person', () => {
    const query = new URL(gatewaySocketUrl('wss://example.test', 'd1').url).searchParams;

    // A browser test run: no native shell, so `web`; the version is the one the gate compares.
    expect(query.get('platform')).toBe('web');
    expect(query.get('app_version')).toBe(getClientAppVersion());
    expect([...query.keys()].sort()).toEqual(['app_version', 'caps', 'device_id', 'platform']);
  });

  it('never writes the token into the line it logs', () => {
    const { url, redacted } = gatewaySocketUrl('wss://example.test', 'd1', 'secret-token');

    expect(url).toContain('secret-token');
    expect(redacted).not.toContain('secret-token');
  });

  it('carries a ticket INSTEAD of the token, never both, and masks it in the logged form', () => {
    const { url, redacted } = gatewaySocketUrl('wss://example.test', 'd1', 'access-tok', 'tkt');
    const query = new URL(url).searchParams;

    expect(query.get('ticket')).toBe('tkt');
    expect(query.get('token')).toBeNull();
    expect(url).not.toContain('access-tok');
    expect(redacted).not.toContain('tkt');
    expect(redacted).toContain('ticket=***');
  });

  it.each([
    ['WebMlsService', webMlsService],
    ['TauriMlsService', tauriMlsService],
  ])('%s opens its socket through it', (_name, source) => {
    expect(source).toMatch(/gatewaySocketUrl\(/);
    expect(source).not.toMatch(/\/api\/ws\?device_id=/);
    // A member socket never puts the access token in the URL: the ticket (or the cookie) only.
    expect(source).toMatch(/gatewaySocketUrl\(\s*\w+,\s*deviceId,\s*undefined,\s*ticket\s*\)/);
  });
});
