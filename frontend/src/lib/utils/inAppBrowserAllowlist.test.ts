import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  LYDIA_PAYER_HOSTS,
  SIGN_IN_HOSTS,
  isLydiaPayerUrl,
  isSignInUrl,
} from './inAppBrowserAllowlist';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const plugin = '../../../src-tauri/plugins/tauri-plugin-customtabs/';

/** The quoted hosts of the list a source declares, in order. */
function hostsOf(source: string, declaration: RegExp): string[] {
  const body = source.match(declaration)?.[1] ?? '';
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/**
 * EACH ALLOWLIST OF THE IN-APP BROWSER HAS FOUR COPIES (TypeScript, Rust, Kotlin, Swift) because
 * each layer enforces it on its own: the webview is granted the commands, so no single layer may be
 * trusted to be the only gate. They are the same lists.
 */
describe('the payer page allowlist is the same in every layer', () => {
  it('matches the two Lydia base URLs the backend calls', () => {
    const provider = read('../../../../apps/core-service/src/payment/lydia-payment-provider.ts');
    const bases = [...provider.matchAll(/BASE_URL\s*=\s*'https:\/\/([^'/]+)'/g)].map((m) => m[1]);
    expect([...LYDIA_PAYER_HOSTS].sort()).toEqual(bases.sort());
  });

  it.each([
    ['Rust', 'src/url_gate.rs', /LYDIA_PAYER_HOSTS: \[&str; \d+\] = \[([^\]]*)\]/],
    ['Kotlin', 'android/src/main/java/UrlGate.kt', /LYDIA_PAYER_HOSTS = listOf\(([^)]*)\)/],
    ['Swift', 'ios/Sources/UrlGate.swift', /lydiaPayerHosts = \[([^\]]*)\]/],
  ])('%s lists exactly the TypeScript hosts', (_label, file, declaration) => {
    expect(hostsOf(read(`${plugin}${file}`), declaration)).toEqual([...LYDIA_PAYER_HOSTS]);
  });

  it('each native payer entry point calls its gate before presenting anything', () => {
    expect(read(`${plugin}src/commands.rs`)).toMatch(/check_payer_url\(&url\)\?;/);
    expect(read(`${plugin}android/src/main/java/CustomTabsPlugin.kt`)).toMatch(
      /payerUrlRefusal\(args\.url\)/
    );
    expect(read(`${plugin}ios/Sources/CustomTabsPlugin.swift`)).toMatch(
      /payerUrlRefusal\(args\.url\)/
    );
  });
});

describe('the sign-in page allowlist is the same in every layer', () => {
  it('is the identity provider the app signs in through, not a legacy alias', () => {
    expect([...SIGN_IN_HOSTS]).toEqual(['miconnect.emse.fr']);
  });

  it.each([
    ['Rust', 'src/url_gate.rs', /SIGN_IN_HOSTS: \[&str; \d+\] = \[([^\]]*)\]/],
    ['Kotlin', 'android/src/main/java/UrlGate.kt', /SIGN_IN_HOSTS = listOf\(([^)]*)\)/],
    ['Swift', 'ios/Sources/UrlGate.swift', /signInHosts = \[([^\]]*)\]/],
  ])('%s lists exactly the TypeScript hosts', (_label, file, declaration) => {
    expect(hostsOf(read(`${plugin}${file}`), declaration)).toEqual([...SIGN_IN_HOSTS]);
  });

  it('each native sign-in entry point calls its gate before presenting anything', () => {
    expect(read(`${plugin}src/commands.rs`)).toMatch(/check_sign_in_url\(&url\)\?;/);
    expect(read(`${plugin}android/src/main/java/CustomTabsPlugin.kt`)).toMatch(
      /signInUrlRefusal\(args\.url\)/
    );
    expect(read(`${plugin}ios/Sources/CustomTabsPlugin.swift`)).toMatch(
      /signInUrlRefusal\(args\.url\)/
    );
  });

  it('refuses everything but https on the identity provider (TypeScript)', () => {
    expect(isSignInUrl('https://miconnect.emse.fr/application/o/authorize/?a=b')).toBe(true);
    for (const url of [
      'http://miconnect.emse.fr/application/o/authorize/',
      'https://evil.example/application/o/authorize/',
      'https://miconnect.emse.fr.evil.example/x',
      'https://miconnect.emse.fr@evil.example/x',
      'https://miconnect.emse.fr:8443/x',
      'https://auth.canari-emse.fr/x',
      'https://lydia-app.com/collect/payment/abc',
      'javascript:alert(1)',
      '',
    ]) {
      expect(isSignInUrl(url), url).toBe(false);
    }
    expect(isLydiaPayerUrl('https://miconnect.emse.fr/x')).toBe(false);
  });
});
