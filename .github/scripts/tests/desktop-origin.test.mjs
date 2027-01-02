#!/usr/bin/env bun
/**
 * THE DESKTOP APP LOADS FROM AN ORIGIN THE SERVERS KNOW (2026-12-30).
 *
 * v1.12.5-alpha.3's Windows app served its frontend through `tauri-plugin-localhost` on
 * `http://localhost:1421` and opened on "cannot reach Canari from this network": every server
 * (CORS, the refresh-cookie transport, account restore) knows `http://tauri.localhost` for Windows
 * and `tauri://localhost` for WebKit, and nothing else. A loopback origin is shared with any local
 * software, and the refresh cookie would be a third-party one. So the window is Tauri's own origin,
 * and this reads the three places that must agree:
 *
 * - the Rust shell loads `WebviewUrl::App`, never an external URL, and the localhost plugin is gone
 *   (code and manifest), and no window config switches the scheme to https (which would change the
 *   origin to one only Android uses);
 * - every server's `TAURI_WEBVIEW_ORIGINS` (core, social, media, chat-delivery) holds the two
 *   desktop origins, and so does the chat gateway's and call service's default upgrade list;
 * - the Authentik DEV and PRODUCTION providers register the desktop callback and sign-out URL
 *   (alphas read dev, the stable reads production).
 *
 * Usage: bun .github/scripts/tests/desktop-origin.test.mjs   (no arguments, no network)
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const stripRust = (t) => t.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');

let failures = 0;
const check = (cond, okMsg, badMsg) => {
  if (cond) console.log(`  ok   ${okMsg}`);
  else {
    failures++;
    console.log(`  FAIL ${badMsg}`);
  }
};

// The origins a desktop window presents: Windows (WebView2), macOS and Linux (WebKit).
export const DESKTOP_ORIGINS = ['http://tauri.localhost', 'tauri://localhost'];

console.log('the Rust shell serves the frontend from Tauri\'s own origin:');
const lib = stripRust(read('frontend/src-tauri/src/lib.rs'));
const cargo = read('frontend/src-tauri/Cargo.toml');
const conf = read('frontend/src-tauri/tauri.conf.json');
check(!/tauri_plugin_localhost/.test(lib) && !/tauri-plugin-localhost/.test(cargo), 'the localhost plugin is gone', 'the localhost plugin is back: the window origin is http://localhost:<port>');
check(!/WebviewUrl::External/.test(lib), 'no window loads an external URL', 'a window loads WebviewUrl::External');
check(!/useHttpsScheme|use_https_scheme/.test(conf + lib), 'no window switches to the https scheme', 'a window sets useHttpsScheme: the origin becomes https://tauri.localhost');

console.log('every server knows the desktop origins:');
for (const f of ['core-service', 'social-service', 'media-service', 'chat-delivery-service']) {
  const t = read(`apps/${f}/src/cors-origins.ts`);
  const block = /TAURI_WEBVIEW_ORIGINS = \[([^\]]*)\]/.exec(t)?.[1] ?? '';
  for (const o of DESKTOP_ORIGINS) {
    check(block.includes(`'${o}'`), `${f} allows ${o}`, `${f} does not list ${o}`);
  }
}
for (const f of ['chat-gateway', 'call-service']) {
  const t = read(`apps/${f}/src/origin.rs`);
  check(DESKTOP_ORIGINS.every((o) => t.includes(o)), `${f}'s origin tests name both desktop origins`, `${f} lost a desktop origin`);
}
check(/tauri:\/\/localhost/.test(read('apps/chat-gateway/src/main.rs')) && /http:\/\/tauri\.localhost/.test(read('apps/chat-gateway/src/main.rs')), 'the chat gateway default list names both', 'the chat gateway default list lost one');

console.log('MiConnect registers the desktop callback:');
const all = read('infrastructure/authentik/blueprints/50-providers.yaml');
// Each provider's own block: alphas point at dev, the stable at production.
const providerBlock = (name, next) => all.slice(all.indexOf(`name: "${name}"`), all.indexOf(`name: "${next}"`));
const providers = {
  production: providerBlock('miconnect-canari', 'miconnect-canari-dev'),
  dev: providerBlock('miconnect-canari-dev', 'miconnect-canari-local'),
};
for (const [estate, bp] of Object.entries(providers)) {
  for (const o of DESKTOP_ORIGINS) {
    for (const [path, type] of [['auth/callback', 'authorization'], ['login', 'logout']]) {
      const url = `${o}/${path}`;
      const entry = new RegExp(`url: "${url}"\\r?\\n\\s*redirect_uri_type: "${type}"`);
      check(entry.test(bp), `${url} is a registered ${type} URI of the ${estate} provider`, `${url} is not registered (${type}) on the ${estate} provider: the desktop sign-in or sign-out would be refused`);
    }
  }
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
