import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultClientConditions, defineConfig } from 'vite';
import { sveltekit } from '@sveltejs/kit/vite';
import kitConfig from './kit.config.js';
import tailwindcss from '@tailwindcss/vite';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { workerStandIns } from './workerStandIns.js';
import { demoBuild, isDemoBuild } from './demo/vitePlugin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appPackage = JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const appVersion = appPackage.version || '0.0.0';

// eslint-disable-next-line no-undef
const host = process.env.TAURI_DEV_HOST;
const devOrigin = host ? `http://${host}:1420` : undefined;

// The host port the LOCAL nginx container publishes (`infrastructure/local/docker-compose.yml`).
// Every `/api/*` request from the dev server goes here rather than to a service, because nginx is
// where a bearer token becomes the `X-User-Id` header the services read - see the proxy block
// below. Overridable for a second estate on one machine, which is why it is not a literal.
const devApiPort = process.env.CANARI_LOCAL_API_PORT || '8081';

/**
 * Whether this build produces a NATIVE app rather than a page a browser loads.
 *
 * Two variables and not one, because the two native pipelines announce themselves differently and
 * both are already in use: the Tauri CLI exports `TAURI_ENV_PLATFORM` to the `beforeBuildCommand`
 * it runs (Android, desktop, `tauri dev`), while the iOS workflow calls `bun run build` itself and
 * sets `TAURI_TARGET` by hand. A build that is neither is a browser build - which is also what
 * `bun run dev` is, so a plain dev server keeps serving the web implementation.
 *
 * @returns true when the bundle being built will run inside a Tauri webview.
 */
function isNativeBuild() {
  // eslint-disable-next-line no-undef
  return !!(process.env.TAURI_TARGET || process.env.TAURI_ENV_PLATFORM);
}

/**
 * Resolves `$lib/mlsServicePlatform` to the implementation this build can actually run.
 *
 * `TauriMlsService` cannot execute in a browser and `WebMlsService` has no business in a Tauri build,
 * where MLS runs in Rust. Both were nevertheless statically imported behind a runtime
 * ternary until 2026-09-16, so each bundle shipped, parsed and evaluated the one it could never
 * call. The choice is known when the bundle is built, so it is made here.
 *
 * It rewrites the RESOLUTION and not the source: the web file stays the module TypeScript, vitest
 * and `bun run dev` see, and only a native build is redirected. `scripts/check-platform-service.mjs`
 * asserts afterwards that exactly one of the two reached the output.
 *
 * @returns {import('vite').Plugin}
 */
function platformMlsService() {
  const nativeFile = path.join(__dirname, 'src/lib/mlsServicePlatform.native.ts');
  return {
    name: 'platform-mls-service',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!isNativeBuild()) return null;
      if (!/(^|\/)mlsServicePlatform$/.test(source)) return null;
      const resolved = await this.resolve(nativeFile, importer, { ...options, skipSelf: true });
      return resolved?.id ?? nativeFile;
    },
  };
}

/** @returns {import('vite').Plugin} */
function protobufPatch() {
  return {
    name: 'protobuf-patch',
    transform(code, id) {
      // https://github.com/protobufjs/protobuf.js/issues/1754
      if (id.endsWith('@protobufjs/inquire/index.js')) {
        return {
          code: code.replace(`eval("quire".replace(/^/,"re"))`, 'require'),
          map: null,
        };
      }
    },
  };
}

/**
 * Emits `mls_wasm_bg.wasm` ONCE, by pointing the worker pass at the app bundle's asset directory.
 *
 * Vite builds every `?worker` entry in a SECOND rollup pass, and SvelteKit gives that pass its own
 * asset directory: `_app/immutable/workers/assets/[name]-[hash][extname]`, where the app bundle
 * uses `_app/immutable/assets/[name].[hash][extname]`. Three workers import `mlsWasmLoader`, so the
 * same 5,4 Mo binary was written twice under two URLs - and two URLs are two cache entries, so a
 * cold load downloaded it twice, in parallel, before anything could decrypt. Measured on Firefox
 * against production 2026-09-15: 7 664 ms for `assets/mls_wasm_bg.ZX5A_PDr.wasm` and 8 782 ms for
 * `workers/assets/mls_wasm_bg-ZX5A_PDr.wasm`. The identical content hash is the proof they are one
 * file.
 *
 * THE PATTERN IS READ FROM THE APP BUNDLE, NEVER COPIED. A literal here would be a second copy of
 * a SvelteKit internal, silently wrong the day it changes - and "silently" is the whole problem,
 * since a wrong pattern just brings the duplicate back. Reading it means the two emits are the same
 * path by construction: same name, same content hash, one file, one URL, and the worker's fetch is
 * a cache hit.
 *
 * `order: 'post'` is load-bearing. Vite merges each plugin's `config` result OVER the user config,
 * so the same three lines written directly in `defineConfig` are overwritten by
 * `vite-plugin-sveltekit-compile` and do nothing at all - measured here, with a full build.
 *
 * `apply: 'build'` is too, for the opposite reason. The dev server serves workers as modules and
 * emits no asset at all, so there is no duplicate to collapse and no `build.rollupOptions.output`
 * to read - and the throw below, which is right during a build, then fires on `svelte-check` and on
 * `vite dev` instead. It did: 10 files, every one of them unrelated to wasm.
 *
 * @returns {import('vite').Plugin}
 */
function oneWasmAsset() {
  return {
    name: 'one-wasm-asset',
    apply: 'build',
    config: {
      order: 'post',
      handler(config) {
        const output = config.build?.rollupOptions?.output;
        const appAssets = (Array.isArray(output) ? output[0] : output)?.assetFileNames;
        if (typeof appAssets !== 'string') {
          // FAIL, never fall back to a literal: a build that quietly keeps the two directories
          // apart ships the duplicate download again, and nothing downstream would say so.
          throw new Error(
            '[one-wasm-asset] the app bundle has no string `build.rollupOptions.output.assetFileNames`' +
              ' to follow - SvelteKit changed its output shape, so this plugin (and the single-emit' +
              ' guarantee it carries) must be revisited rather than guessed at.'
          );
        }
        return { worker: { rollupOptions: { output: { assetFileNames: appAssets } } } };
      },
    },
  };
}

/**
 * Where `$lib` resolves: `src/lib`, posix-spelled, matched exactly as `$lib` or `$lib/...` - the
 * same string-form Vite alias SvelteKit generated from the deprecated `kit.alias` (its
 * `get_config_aliases`), so no import resolves anywhere new. TypeScript reads the same mapping from
 * `paths` in tsconfig.json.
 */
const LIB_ALIAS = {
  find: '$lib',
  replacement: path.resolve(__dirname, 'src/lib').split(path.sep).join('/'),
};

/**
 * THE ON-DEVICE TRANSCRIPTION RUNTIME IS NOT PART OF THE BUNDLE (`lib/transcription`, the web path
 * of the "Transcrire" action). `@huggingface/transformers` imports `onnxruntime-web/webgpu`, whose
 * default build embeds `new URL("ort-wasm-...wasm", import.meta.url)`: Vite would emit a 27 MB
 * WebAssembly file into every build, native apps included. The shipped model is quantised and runs on
 * the CPU build only, so the import is pointed at `onnxruntime-web/wasm` and, through the
 * `onnxruntime-web-use-extern-wasm` condition, at its EXTERNAL-wasm form: a loader that is handed its
 * wasm (the consent-gated, hash-checked kit file) instead of fetching one. Only that package reads the
 * condition, so nothing else resolves differently.
 */
const ORT_ALIAS = { find: /^onnxruntime-web\/webgpu$/, replacement: 'onnxruntime-web/wasm' };

// https://vite.dev/config/
/**
 * The web build's name, as `/_app/version.json` serves it (`kit.config.js`). Required: a bundle that
 * cannot say which build it is cannot take part in the MLS worker's served-build decision, so a
 * config without one fails the build here rather than ship a worker that refuses every tab.
 */
const WEB_BUILD = kitConfig.version?.name;
if (!WEB_BUILD) throw new Error('kit.config.js names no version: the web build has no identity');

export default defineConfig(async () => ({
  resolve: {
    alias: [ORT_ALIAS, LIB_ALIAS],
    conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions],
  },
  // The page modules a worker cannot load are replaced by stand-ins in the WORKER passes only.
  // A demo build swaps the WASM modules in the worker passes too: three workers import the loader.
  worker: { plugins: () => [workerStandIns(), ...(isDemoBuild() ? [demoBuild()] : [])] },
  build: {
    // The app's shared chunk measures 1,058.59 kB (2026-12-08), the largest after it is the lazy
    // mediabunny encoder at 763.69 kB. The limit is that measured size rounded up, so the warning
    // returns the day the shared chunk grows; it is not a blanket raise (docs/wiki/build-warnings.md).
    // The split that removes the raise is planned: docs/wiki/backlog.d/boot-render-and-load-performance.md.
    chunkSizeWarningLimit: 1060,
  },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
    // The build name `/_app/version.json` serves (kit.config.js `version.name`), compiled into every
    // bundle - the browser-wide MLS worker's included, which cannot read `$app/env`. It makes each
    // build's worker a different script (so a different SharedWorker), and it is the worker's own
    // build for the served-build decision (docs/wiki/frontend/mls-shared-worker.md).
    'import.meta.env.VITE_WEB_BUILD': JSON.stringify(WEB_BUILD),
  },
  plugins: [
    // `bun run demo` ONLY: fictional MLS service, WASM stubs, fake network. Chosen here, when the
    // config loads, and never carried into a bundle (docs/wiki/frontend/demo-mode.md).
    ...(isDemoBuild() ? [demoBuild()] : []),
    platformMlsService(),
    tailwindcss(),
    // Paraglide must compile before SvelteKit so the generated runtime in
    // src/lib/paraglide is available to the app. EVERY compiler option (strategy, isServer, output
    // structure) lives in project.inlang/paraglide.config.js, which the `paraglide:compile` CLI reads
    // too: the two writers must emit byte-identical files or they invalidate each other's cache and
    // `vite dev` rewrites ~4,500 files before listening (docs/wiki/frontend/i18n.md).
    paraglideVitePlugin({
      project: './project.inlang',
      outdir: './src/lib/paraglide',
    }),
    sveltekit(kitConfig),
    oneWasmAsset(),
    protobufPatch(),
  ],

  // Pre-bundle Tauri/heavy deps at startup so Vite never re-optimizes them
  // mid-session - which triggers an HMR full-reload that Android WebView
  // cannot handle (Failed to fetch dynamically imported module).
  //
  // THIS LIST WAS HALF THE DEPENDENCIES, AND AN INCOMPLETE LIST BUYS NOTHING. Measured 2026-09-03
  // on a cold cache: the optimizer discovered 36 more packages in four waves and forced THREE full
  // page reloads, the last of them logging the very error this comment was written about. A reload
  // is not merely slow - it destroyed an OIDC login in flight, because an authorization code is
  // single-use, so the local estate looked broken when only the dev server was. It would equally
  // void a campaign measurement mid-run.
  //
  // So the rule is: anything imported anywhere in the app belongs here, not just the heavy or
  // native things. Every entry below was OBSERVED being discovered - none is speculative - and the
  // way to extend the list is to read `dependencies optimized:` out of the dev-server log after
  // exercising a new route, never to guess.
  optimizeDeps: {
    include: [
      '@humanspeak/svelte-markdown',
      '@lucide/svelte',
      '@tauri-apps/api/app',
      '@tauri-apps/api/core',
      '@tauri-apps/api/window',
      '@tauri-apps/plugin-biometric',
      '@tauri-apps/plugin-deep-link',
      '@tauri-apps/plugin-dialog',
      '@tauri-apps/plugin-fs',
      '@tauri-apps/plugin-http',
      '@tauri-apps/plugin-notification',
      '@tauri-apps/plugin-opener',
      '@tauri-apps/plugin-os',
      '@tauri-apps/plugin-sql',
      '@tauri-apps/plugin-store',
      '@tauri-apps/plugin-websocket',
      '@zumer/snapdom',
      'highlight.js/lib/core',
      'highlight.js/lib/languages/bash',
      'highlight.js/lib/languages/c',
      'highlight.js/lib/languages/cpp',
      'highlight.js/lib/languages/css',
      'highlight.js/lib/languages/go',
      'highlight.js/lib/languages/java',
      'highlight.js/lib/languages/javascript',
      'highlight.js/lib/languages/json',
      'highlight.js/lib/languages/kotlin',
      'highlight.js/lib/languages/markdown',
      'highlight.js/lib/languages/php',
      'highlight.js/lib/languages/plaintext',
      'highlight.js/lib/languages/python',
      'highlight.js/lib/languages/rust',
      'highlight.js/lib/languages/sql',
      'highlight.js/lib/languages/typescript',
      'highlight.js/lib/languages/xml',
      'highlight.js/lib/languages/yaml',
      'jspdf',
      'pdfjs-dist',
      // Both specifiers, because they are two cache entries: the app imports the extensionless one
      // and the generated `src/lib/proto/canari.js` imports `protobufjs/minimal.js`.
      'protobufjs/minimal',
      'protobufjs/minimal.js',
      'qrcode',
      'svelte-dnd-action',
    ],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || '0.0.0.0',
    origin: devOrigin,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    // ONE ENTRY POINT, BECAUSE AUTHENTICATION LIVES IN NGINX AND NOWHERE ELSE.
    //
    // This block used to name each service directly - `/api/users` to 3012, `/api/mls/` to 3010,
    // and so on - which skips nginx, and nginx is what turns a bearer token into the
    // `X-User-Id` header every service actually reads. So a local login SUCCEEDED and then every
    // authenticated request answered
    // `401 Missing X-User-Id header - ensure the request passes through nginx auth`.
    // Measured 2026-09-02 by performing a real login against the local estate.
    //
    // TWO OF THE OLD ENTRIES FORGED PART OF THAT WORK: `/api/mls/` and `/api/calls/` set
    // `x-user-logged-in: true` by hand, unconditionally. That is worse than the 401 - it made an
    // unauthenticated caller look logged in, locally only, on exactly the routes the MLS work is
    // measured on. Both are gone with the rest of the table.
    //
    // The nginx config (`infrastructure/local/Dockerfile.frontend`, the single source of truth for
    // it) covers every `/api/*` route this table did and NINE FAMILIES IT DID NOT - `/api/admin`,
    // `/api/groups`, `/api/payments`, `/api/moderation`, `/api/external`, `/api/minesweeper`,
    // `/api/public/`, `/api/media/public/` and the calendar `.ics` feed - which were therefore
    // broken in local development and are not any more. It reproduces both rewrites this table
    // performed (`/api/call` -> `/ws`, `/api/chat-delivery-health` -> `/api/health`) and upgrades
    // websockets, so routing through it loses nothing.
    //
    // `/ws` STAYS DIRECT and is the only thing that does: it is not under `/api/`, nginx has no
    // location for it, and it is the client's own alias for `/api/ws`.
    //
    // A BARE `/channels` RULE SAT HERE UNTIL 2026-09-18 AND ROUTED NOTHING. It was believed to be
    // what kept an unverified-JWT branch alive in `social-service`'s guard, and it was neither:
    // `social-service` mounts `setGlobalPrefix('api')` over `@Controller('channels')`, so the only
    // path it has ever served is `/api/channels/...`, and no line of the frontend asks for the bare
    // one. The rule pointed a path nobody requests at a service that would have 404'd it. Deleted
    // with the branch it was supposed to justify.
    // A demo build (CANARI_DEMO=1) answers from fixtures: it must never proxy to a local backend.
    proxy: isDemoBuild()
      ? undefined
      : {
          '/api': {
            target: `http://localhost:${devApiPort}`,
            changeOrigin: true,
            ws: true,
          },
          '/ws': {
            target: 'ws://localhost:3000',
            ws: true,
            changeOrigin: true,
            rewrite: () => '/api/ws',
          },
        },
    watch: {
      // 3. tell Vite to ignore watching `src-tauri` and all Rust build artifacts.
      // mls-core/target and mls-wasm/target contain hundreds of thousands of files
      // (doc HTML, object files) that exhaust the system inotify watcher limit,
      // causing ENOSPC errors that crash the dev server before the window loads.
      ignored: ['**/src-tauri/**', '**/target/**', '**/.git/**'],
    },
    fs: {
      strict: false,
    },
  },
}));
