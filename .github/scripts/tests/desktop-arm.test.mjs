#!/usr/bin/env bun
/**
 * THE DESKTOP ARM IS A LIBRARY THAT HOLDS NOTHING BACK (2026-12-27). Nothing here can run off GitHub,
 * so this reads the two files for the shape the owner's decisions need:
 *
 * - `desktop.yml` is `workflow_call` (plus a dispatch), never a trigger of its own, and not a fifth way
 *   into the chain (no `workflow_run`, no `push`); it only BUILDS (`contents: read`, no release write,
 *   no persisted credential) and a production-estate dispatch is refused off `main`;
 * - `release.yml` calls it from the bump's commit, never `main`;
 * - NO estate job waits for the build: a red desktop leg must never delay production or a store;
 * - ATTACHING is `desktop-attach`, which waits for the estate the build points at: a stable's
 *   installers wait for `serve-prod` SUCCESS (a store arm failing must not leave a public client of
 *   version X on a production still at X-1), an alpha's for `serve-dev`;
 * - it is skipped for a server-only release (no client changed);
 * - macOS alone is optional, and the Windows installer is NSIS (the MSI refuses a pre-release string);
 * - it runs no store step; the only signing secrets it reads are the opt-in ones of `desktop-signing.sh`
 *   (owner, 2026-12-30), and no Android or iOS distribution secret.
 *
 * Usage: bun .github/scripts/tests/desktop-arm.test.mjs   (no arguments, no network)
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const strip = (t) =>
  t
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
const desktop = read('.github/workflows/desktop.yml');
const release = read('.github/workflows/release.yml');

let failures = 0;
const check = (cond, good, evil) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${cond ? good : evil}`);
  if (!cond) failures += 1;
};

/** The text of one top-level job of a workflow, comments removed. */
export function jobBlock(text, name) {
  const jobs = text.slice(text.indexOf('\njobs:\n'));
  const start = jobs.indexOf(`\n  ${name}:\n`);
  if (start === -1) return '';
  const rest = jobs.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z0-9-]+:\n/);
  return strip(next === -1 ? rest : rest.slice(0, next + 1));
}

const code = strip(desktop);
console.log('desktop.yml is a library with no door of its own:');
check(/^  workflow_call:/m.test(code), 'it is callable', 'it is not workflow_call, so release.yml cannot use it');
check(!/^  (workflow_run|push|pull_request|schedule|release):/m.test(code), 'it has no trigger of its own', 'it grew a trigger: a fifth way into the chain');
check(!/\bpublish\b/.test(code), 'it has no publish switch: it cannot attach to a release', 'it grew a publish switch');
check(!/gh release|contents: write/.test(code), 'it writes to no release', 'it writes to a release: the upload belongs to desktop-attach');
check(/contents: read/.test(code), 'its build job is contents: read', 'its build job is not contents: read');
check(/persist-credentials: false/.test(code), 'checkout persists no credential', 'checkout persists the token');
check(/workflow_dispatch' && format\('\{0\}', inputs\.prerelease\) != 'true' && github\.ref != 'refs\/heads\/main'/.test(code), 'a production-estate dispatch off main is refused', 'a dispatch can read production secrets from any branch');
check(/SHA256SUMS_/.test(code), 'it publishes SHA-256 sums with the installers', 'no checksums beside the unsigned installers');
check(/desktop-collect\.sh/.test(code) && /two bundles map to/.test(read('.github/scripts/desktop-collect.sh')), 'a name collision fails instead of last-wins (in the collect script the workflow calls)', 'two bundles may overwrite each other');
check(!/uses: .*(upload-google-play|testflight)|altool|submit\.mjs/.test(code), 'it reaches no store', 'it reaches a store');
// Signing is OPT-IN BY SECRET since 2026-12-30 (`desktop-signing.sh`): the workflow may read exactly these
// code-signing secrets and no store or Android one. A new one is a decision, so it fails here first.
const signingSecrets = [...new Set(code.match(/secrets\.(?:ANDROID_KEY\w*|APPLE_\w+|\w*CERTIFICATE\w*|\w*SIGNING_IDENTITY|MACOS_\w+|SIGNPATH_\w+|APP_STORE_CONNECT_\w+)/g) || [])].sort().join(',');
const expectedSigning = ['APP_STORE_CONNECT_API_KEY_P8', 'APP_STORE_CONNECT_ISSUER_ID', 'APP_STORE_CONNECT_KEY_ID', 'MACOS_DEVID_CERTIFICATE_BASE64', 'MACOS_DEVID_CERTIFICATE_PASSWORD', 'MACOS_DEVID_SIGNING_IDENTITY', 'SIGNPATH_API_TOKEN', 'SIGNPATH_ORGANIZATION_ID'].map((n) => `secrets.${n}`).join(',');
check(signingSecrets === expectedSigning, 'it reads only the opt-in signing secrets (macOS Developer ID, notarization key, SignPath)', `it reads signing secrets '${signingSecrets}'`);
// The ONE key it holds is the updater's: named exactly, the private half and its password, nothing wider.
const tauriSecrets = [...new Set(code.match(/secrets\.TAURI_[A-Z_]+/g) || [])].sort().join(',');
check(tauriSecrets === 'secrets.TAURI_SIGNING_PRIVATE_KEY,secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'the only Tauri secrets are the updater key and its password', `it reads Tauri secrets '${tauriSecrets}'`);
check(/desktop-updater-preflight\.sh/.test(code), 'the updater key pair is asserted before the build', 'the build runs without asserting the updater key pair');
check(/SIGNER_CMD: bun --cwd frontend tauri signer sign/.test(code) && /TAURI_SIGNING_PRIVATE_KEY_PASSWORD/.test(code.split('Build the desktop bundles')[0]), 'the preflight test-signs with the key AND its password', 'the preflight no longer test-signs: a wrong password only shows after the build');
check(/desktop-version-conf\.sh src-tauri\/tauri\.updater\.conf\.json/.test(code) && /--config src-tauri\/tauri\.desktop-build\.conf\.json/.test(code), 'the desktop build turns the updater artefacts on, under the full version', 'the desktop build does not create updater artefacts under the full version');
check(/bundles: dmg,app/.test(code), 'macOS builds the app bundle (the updater archive needs it)', 'macOS lost the app bundle: no updater archive');
check(!/ref: main$/m.test(code), 'it never checks out main by name', 'it checks out main by name');

console.log('the matrix:');
check(/name: Windows[\s\S]*?bundles: nsis/.test(code), 'Windows builds NSIS only (the MSI refuses 1.12.4-alpha.1)', 'Windows no longer pins NSIS');
check(/name: Linux[\s\S]*?optional: false/.test(code) && /name: Windows[\s\S]*?optional: false/.test(code), 'Linux and Windows are required legs', 'a first-scope leg is optional');
check(/name: macOS[\s\S]*?optional: true/.test(code), 'macOS alone is optional', 'macOS is not optional: it would hold a release it never held');
check(/continue-on-error: \$\{\{ matrix\.optional \}\}/.test(code), 'optional is what continue-on-error reads', 'continue-on-error ignores matrix.optional');
check(!/--bundles all|bundles: all/.test(code), 'no leg builds `all`', 'a leg builds `all`');

console.log('release.yml calls it and nothing waits for it:');
const arm = jobBlock(release, 'desktop');
check(arm !== '', 'release.yml has a desktop job', 'release.yml has no desktop job');
check(/uses: \.\/\.github\/workflows\/desktop\.yml/.test(arm), 'it calls desktop.yml', 'it does not call desktop.yml');
check(/needs: \[preflight, bump\]/.test(arm), 'it needs only the preflight and the bump', 'it waits for more than the preflight and the bump');
check(/sha: \$\{\{ needs\.bump\.outputs\.sha \}\}/.test(arm), 'it builds the bump commit', 'it does not build the bump commit');
check(/contents: read/.test(arm) && !/contents: write/.test(arm), 'the build arm is contents: read', 'the build arm holds a write scope');
check(/kind != 'server'/.test(arm), 'a server-only release skips it', 'a server-only release would build desktop apps');
for (const job of ['serve-prod', 'serve-dev', 'shipped', 'notes', 'web-hashes', 'android', 'ios']) {
  const b = jobBlock(release, job);
  const needs = (b.match(/^\s+needs: .*$/m) || [''])[0];
  check(b !== '' && !/desktop/.test(needs), `${job} does not wait for desktop`, `${job} waits for desktop (or is gone): a red desktop leg would hold it`);
}

console.log('the attach jobs publish last, after the estate the build points at:');
const needsOf = (b) => (b.match(/^\s+needs: .*$/m) || [''])[0];
const stable = jobBlock(release, 'desktop-attach-stable');
const dev = jobBlock(release, 'desktop-attach-dev');
check(stable !== '' && dev !== '', 'release.yml has both attach jobs', 'an attach job is missing: some installers are never attached');
check(/needs: \[preflight, desktop, serve-prod\]/.test(stable), 'a stable waits for the build AND serve-prod', `a stable's needs are '${needsOf(stable).trim()}': a client could be published before production took it`);
check(/kind == 'stable'/.test(stable), 'the stable job is the stable only', 'the stable job is not limited to a stable');
check(/manifest: 'true'/.test(stable) && !/manifest/.test(dev), 'only a stable publishes the update manifest', 'an alpha would publish a manifest the stable channel then follows');
check(/needs: \[preflight, desktop, serve-dev\]/.test(dev), 'an alpha waits for the build AND serve-dev', `an alpha's needs are '${needsOf(dev).trim()}'`);
check(/kind == 'prerelease'/.test(dev), 'the dev job is the pre-release only', 'the dev job is not limited to a pre-release');
for (const [n, b] of [['stable', stable], ['dev', dev]]) {
  check(!/always\(\)|\.result/.test(b), `${n}: a plain success dependency, no always()`, `${n}: always() or a result test turns the gate into a formality`);
  check(/contents: write/.test(b) && /attach-desktop/.test(b), `${n}: the only job with contents: write, via the composite action`, `${n}: lacks contents: write or the attach action`);
  check(/persist-credentials: false/.test(b), `${n}: checkout persists no credential`, `${n}: checkout persists the token`);
}
const action = strip(read('.github/actions/attach-desktop/action.yml'));
check(/gh release upload/.test(action) && /pattern: desktop-\*/.test(action), 'the action uploads the desktop artefacts', 'the attach action uploads nothing');
check(action.indexOf('desktop-out/* --clobber') < action.indexOf('latest.json --clobber') && action.includes('inputs.manifest'), 'the manifest is uploaded AFTER the installers it points at', 'the manifest can exist before its installers');

check(
  /kind == 'prerelease' && vars\.DEV_ENVIRONMENT_ENABLED != 'true'/.test(jobBlock(release, 'desktop-not-attached')) &&
    /::warning::/.test(read('.github/workflows/release.yml')),
  'an alpha with dev disabled gets a warning saying why nothing was attached',
  'an alpha with dev disabled skips the attach silently',
);

console.log('the shared env script replaced ONLY the store step of each native workflow:');
const ios = read('.github/workflows/ios.yml');
const iosCode = strip(ios);
check(/- name: Create frontend \.env \(local device\)|LOCAL_CLIENT_ID/.test(iosCode) && /VITE_AUTHENTIK_CLIENT_ID=\$\{LOCAL_CLIENT_ID\}/.test(iosCode), 'ios.yml keeps its local-device .env writer', 'ios.yml lost the local-device .env writer');
check(/TAURI_CONFIG=\$\(jq -c \. src-tauri\/tauri\.local\.conf\.json\)" >> "\$GITHUB_ENV"/.test(iosCode), 'ios.yml keeps the TAURI_CONFIG export for the local device', 'ios.yml lost the TAURI_CONFIG export');
check(/name: Allow the local network \(local device\)\n\s+if: env\.LOCAL_URL != ''/.test(iosCode) && /NSAllowsLocalNetworking/.test(iosCode) && /NSLocalNetworkUsageDescription/.test(iosCode), 'ios.yml keeps the local-network plist step', 'ios.yml lost the local-network plist step');
const storeStep = (t) => (t.match(/- name: Create frontend \.env\n(?:(?!\n      - name:)[\s\S])*/g) || []).find((b) => /secrets\.BASE_URL/.test(b)) || '';
for (const [n, t] of [['ios.yml', iosCode], ['android.yml', strip(read('.github/workflows/android.yml'))]]) {
  const b = storeStep(t);
  check(/IS_PRERELEASE:/.test(b) && /APP_URL: \$\{\{ secrets\.BASE_URL \}\}/.test(b) && /IDP_URL:/.test(b) && /IDP_CLIENT:/.test(b), `${n}: the store step has the four-variable env block`, `${n}: the store step lost its env block`);
  check(/run: bash \.\.\/\.github\/scripts\/native-frontend-env\.sh \.env/.test(b), `${n}: the store step calls the shared script`, `${n}: the store step does not call the shared script`);
}
check(/if: env\.LOCAL_URL == ''/.test(storeStep(iosCode)), 'ios.yml: the store step runs only when LOCAL_URL is empty', 'ios.yml: the store step lost its LOCAL_URL == empty condition');

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall desktop-arm checks passed');
