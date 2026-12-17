import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demoDir = path.join(root, 'src/lib/demo');

/** The origin the demo's fake network answers besides the page's own: a reserved name no DNS resolves. */
export const DEMO_API_ORIGIN = 'https://api.demo.canari.invalid';

/**
 * EVERY build-time variable that names a host the app would call. A contributor's `.env` may name the
 * dev or the production estate; in a demo build each is replaced by {@link DEMO_API_ORIGIN}, which the
 * fake network answers, so no real request can leave. `demoBuild.test.ts` fails when `src/` reads a
 * `VITE_*_URL`, `_ORIGIN` or `_URI` this list lacks.
 */
export const DEMO_URL_ENV = [
  'VITE_AUTHENTIK_REDIRECT_URI',
  'VITE_AUTHENTIK_URL',
  'VITE_CALL_URL',
  'VITE_CORE_URL',
  'VITE_DELIVERY_URL',
  'VITE_FRONTEND_URL',
  'VITE_GATEWAY_URL',
  'VITE_MEDIA_URL',
  'VITE_SOCIAL_URL',
];

/** The one environment variable that selects a demo build. Read ONCE, by `vite.config.js`, at build time. */
export const DEMO_ENV = 'CANARI_DEMO';

/**
 * Whether this build is the DEMO build (`bun run demo`).
 *
 * The answer is fixed when the config is loaded and is never carried into the bundle: nothing in
 * `src/` reads {@link DEMO_ENV}, so a production bundle has no switch to turn on, by URL, storage or
 * environment. `demoBuild.test.ts` pins that, and `scripts/check-no-demo.mjs` asserts it on the
 * emitted output of every build.
 *
 * @param {NodeJS.ProcessEnv} env The environment to read, injectable for the test.
 * @returns {boolean}
 */
export function isDemoBuild(env = process.env) {
  return env[DEMO_ENV] === '1';
}

/**
 * What a DEMO build resolves in place of the modules it cannot, or must not, run: `[pattern of the
 * import, file that answers it]`. The patterns match the RESOLVED path, whatever spelling asked.
 *
 * - the MLS service of the platform seam, replaced by a fictional one (no keys, no crypto);
 * - the generated WASM bindings of the MLS core and of the mail TLS client (`bun run generate` needs
 *   Rust and wasm-pack), replaced by stubs that say, when called, that the demo has no cryptography.
 *
 * The generated protobuf module is NOT here: `pbjs` is plain JavaScript, so `bun run demo` generates
 * it for real and the demo speaks the app's own wire format.
 */
/** @type {ReadonlyArray<readonly [RegExp, string]>} */
export const DEMO_SWAPS = [
  [/(^|\/)mlsServicePlatform$/, 'mlsServicePlatform.demo.ts'],
  [/\/lib\/wasm\/mls_wasm\.js$/, 'wasm/mls_wasm.ts'],
  [/\/lib\/wasm\/mls_wasm_bg\.wasm(\?url)?$/, 'wasm/wasmUrl.ts'],
  [/\/lib\/wasm\/mail-tls\/mail_tls\.js$/, 'wasm/mail_tls.ts'],
  [/\/lib\/wasm\/mail-tls\/mail_tls_bg\.wasm(\?url)?$/, 'wasm/wasmUrl.ts'],
];

/**
 * Vite plugin of the demo build: swaps the modules of {@link DEMO_SWAPS} and puts the boot script
 * (`src/lib/demo/boot.ts`) first in the client hooks, where it installs the fake network before the app
 * evaluates. Added to the config ONLY when {@link isDemoBuild}.
 *
 * @returns {import('vite').Plugin}
 */
export function demoBuild() {
  return {
    name: 'canari-demo-build',
    enforce: 'pre',
    // The file watcher must not crawl `node_modules`: on a fresh Windows checkout it walked ~300
    // packages for tens of minutes before the server listened, and a demo has no use for HMR on them.
    config: () => ({
      // Every host the app would call is named, so a `.env` of a real estate cannot reach the demo
      // (and `ChannelService` would fall back to a relative path the app's own fetch refuses); the demo names a reserved `.invalid` origin, which `fakeNetwork.ts` answers.
      define: Object.fromEntries(
        DEMO_URL_ENV.map((name) => [`import.meta.env.${name}`, JSON.stringify(DEMO_API_ORIGIN)])
      ),
      server: { watch: { ignored: ['**/node_modules/**', '**/.svelte-kit/**', '**/build/**'] } },
    }),
    async resolveId(source, importer, options) {
      for (const [pattern, file] of DEMO_SWAPS) {
        if (!pattern.test(source.split('?')[0]) && !pattern.test(source)) continue;
        const target = path.join(demoDir, file);
        const resolved = await this.resolve(target, importer, { ...options, skipSelf: true });
        return resolved?.id ?? target;
      }
      return null;
    },
    // SvelteKit does not run `transformIndexHtml`, so the boot script is the first import of the
    // client hooks module, which the generated app entry evaluates before any route module.
    transform(code, id) {
      if (!id.split('?')[0].endsWith('/src/hooks.client.ts')) return null;
      return { code: `import '$lib/demo/boot';\n${code}`, map: null };
    },
  };
}
