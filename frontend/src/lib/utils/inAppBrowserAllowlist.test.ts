import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LYDIA_PAYER_HOSTS, isLydiaPayerUrl, isSignInUrl } from './inAppBrowserAllowlist';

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

describe('the sign-in page allowlist has ONE source: the identity provider of the build', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('the Rust gate is the authority: it runs before the native layers and embeds the build value', () => {
    expect(read(`${plugin}src/commands.rs`)).toMatch(/check_sign_in_url\(&url\)\?;/);
    const buildRs = read(`${plugin}build.rs`);
    expect(buildRs).toMatch(/VITE_AUTHENTIK_URL/);
    expect(buildRs).toMatch(/panic!/);
    expect(read(`${plugin}src/url_gate.rs`)).toMatch(/option_env!\("CANARI_SIGN_IN_HOST"\)/);
  });

  it.each(['android/src/main/java/UrlGate.kt', 'ios/Sources/UrlGate.swift'])(
    '%s holds no sign-in host: a third copy would drift',
    (file) => {
      expect(read(`${plugin}${file}`)).not.toMatch(
        /sign-?in(Hosts|_hosts)|SIGN_IN_HOSTS|miconnect/i
      );
    }
  );

  it('the TypeScript gate reads the same accessor as the auth store', () => {
    expect(read('./inAppBrowserAllowlist.ts')).toMatch(/authentikUrl\(\)/);
    expect(read('../stores/auth.ts')).toMatch(/from '\$lib\/utils\/authentikUrl'/);
  });

  it('accepts https pages on the configured host only', () => {
    vi.stubEnv('VITE_AUTHENTIK_URL', 'https://idp.example/');
    expect(isSignInUrl('https://idp.example/application/o/authorize/?a=b')).toBe(true);
    for (const url of [
      'http://idp.example/application/o/authorize/',
      'https://evil.example/application/o/authorize/',
      'https://idp.example.evil.example/x',
      'https://idp.example@evil.example/x',
      'https://idp.example:8443/x',
      'https://lydia-app.com/collect/payment/abc',
      'javascript:alert(1)',
      '',
    ]) {
      expect(isSignInUrl(url), url).toBe(false);
    }
    expect(isLydiaPayerUrl('https://idp.example/x')).toBe(false);
  });

  it.each(['', 'http://idp.example', 'not a url'])(
    'refuses every page when the build value is %j',
    (value) => {
      vi.stubEnv('VITE_AUTHENTIK_URL', value);
      expect(isSignInUrl('https://idp.example/x')).toBe(false);
      expect(isSignInUrl('http://idp.example/x')).toBe(false);
    }
  );
});
