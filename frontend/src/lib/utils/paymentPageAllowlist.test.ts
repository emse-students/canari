import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LYDIA_PAYER_HOSTS } from './paymentPage';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const plugin = '../../../src-tauri/plugins/tauri-plugin-customtabs/';

/** The quoted hosts of the list a source declares, in order. */
function hostsOf(source: string, declaration: RegExp): string[] {
  const body = source.match(declaration)?.[1] ?? '';
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/**
 * THE PAYER PAGE ALLOWLIST HAS FOUR COPIES (TypeScript, Rust, Kotlin, Swift) because each layer
 * enforces it on its own: the webview is granted the command, so no single layer may be trusted
 * to be the only gate. They are the same list, derived from the backend's two Lydia base URLs.
 */
describe('the payer page allowlist is the same in every layer', () => {
  it('matches the two Lydia base URLs the backend calls', () => {
    const provider = read('../../../../apps/core-service/src/payment/lydia-payment-provider.ts');
    const bases = [...provider.matchAll(/BASE_URL\s*=\s*'https:\/\/([^'/]+)'/g)].map((m) => m[1]);
    expect([...LYDIA_PAYER_HOSTS].sort()).toEqual(bases.sort());
  });

  it.each([
    ['Rust', 'src/payer_url.rs', /LYDIA_PAYER_HOSTS: \[&str; \d+\] = \[([^\]]*)\]/],
    ['Kotlin', 'android/src/main/java/PayerUrl.kt', /LYDIA_PAYER_HOSTS = listOf\(([^)]*)\)/],
    ['Swift', 'ios/Sources/PayerUrl.swift', /lydiaPayerHosts = \[([^\]]*)\]/],
  ])('%s lists exactly the TypeScript hosts', (_label, file, declaration) => {
    expect(hostsOf(read(`${plugin}${file}`), declaration)).toEqual([...LYDIA_PAYER_HOSTS]);
  });

  it('each native entry point calls its gate before presenting anything', () => {
    expect(read(`${plugin}src/commands.rs`)).toMatch(/check_payer_url\(&url\)\?;/);
    expect(read(`${plugin}android/src/main/java/CustomTabsPlugin.kt`)).toMatch(
      /payerUrlRefusal\(args\.url\)/
    );
    expect(read(`${plugin}ios/Sources/CustomTabsPlugin.swift`)).toMatch(
      /payerUrlRefusal\(args\.url\)/
    );
  });
});
