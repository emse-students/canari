#!/usr/bin/env bun
/**
 * THE VENDORED wry'S IPC STOPS ASKING A DESTROYED WEBVIEW FOR ITS URL.
 *
 * A text-size change recreates the activity and destroys its WebView, but a message the page posted
 * just before still reaches `Ipc`'s WebMessageListener afterwards, and `requestUrl` called
 * `WebView.getUrl` on the destroyed view: a `cr_AwContents` stack per message (Mi 9T, 2026-12-07).
 * `RustWebView` now records `destroy()` and `Ipc` drops such a message, logged. The Kotlin runs
 * nowhere in CI, so this reads the text; every predicate is also run against the upstream shape,
 * which it must REJECT. Device reading: docs/wiki/device-verification.md.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '..', '..'));
const KOTLIN = join(ROOT, 'frontend', 'src-tauri', 'patches', 'wry', 'src', 'android', 'kotlin');
let failures = 0;
const check = (what, holds, source, upstream) => {
  if (!holds(source)) {
    failures++;
    console.log(`FAIL ${what}`);
  } else if (holds(upstream)) {
    failures++;
    console.log(`FAIL ${what}: the predicate also accepts the upstream shape, so it proves nothing`);
  } else console.log(`ok   ${what}`);
};

const ipc = readFileSync(join(KOTLIN, 'Ipc.kt'), 'utf8');
const client = readFileSync(join(KOTLIN, 'RustWebViewClient.kt'), 'utf8');
const webview = readFileSync(join(KOTLIN, 'RustWebView.kt'), 'utf8');

check(
  'RustWebView records destroy() before delegating',
  (s) => /override fun destroy\(\)\s*\{\s*isDestroyed = true\s*super\.destroy\(\)/.test(s),
  webview,
  'class RustWebView { fun loadUrlMainThread(url: String) {} }'
);
check(
  'Ipc drops, with a log, a message from a destroyed WebView before it reads the URL',
  (s) => {
    const guard = s.indexOf('webView.isDestroyed');
    const read = s.indexOf('requestUrl(sourceOrigin, isMainFrame)');
    const after = guard === -1 ? '' : s.slice(guard, read);
    return guard !== -1 && read > guard && /logDroppedOnce\(/.test(after) && /return@let/.test(after);
  },
  ipc,
  'body?.let { m -> val url = requestUrl(sourceOrigin, isMainFrame) }'
);

// The history path: the destroyed view's client reported to the old activity, whose app plugin asked it
// canGoBack (the other cr_AwContents stack, Mi 9T 2026-12-11). The report stops at the client.
const historyGuard = (s) => {
  const fn = s.indexOf('override fun doUpdateVisitedHistory');
  const guard = s.indexOf('isDestroyed', fn);
  const report = s.indexOf('onWebViewHistoryChanged(view)', fn);
  const between = guard === -1 ? '' : s.slice(guard, report);
  return fn !== -1 && guard !== -1 && report > guard && /logDroppedOnce\(/.test(between) && /return\s/.test(between + ' ');
};
const upstreamClient =
  'override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) { (view.context as? WryActivity)?.onWebViewHistoryChanged(view) }';
check('the client stops a destroyed WebView reporting its history, logged', historyGuard, client, upstreamClient);
check(
  'the drop is logged once per destroyed WebView, by a compareAndSet',
  (s) => /fun logDroppedOnce\([^)]*\)\s*\{\s*if \(droppedLogged\.compareAndSet\(false, true\)\)/.test(s),
  webview,
  'class RustWebView { fun logDroppedOnce(what: String) { Log.w("x", what) } }'
);

// The tracked generated copies are what an Android build compiles until build.rs rewrites them from the
// patched templates: a copy without the hunks ships the bug (as android-keyboard-media-hook.test.mjs does
// for the keyboard hook).
const GENERATED = join(ROOT, 'frontend', 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'java', 'fr', 'emse', 'canari', 'generated');
const genIpc = readFileSync(join(GENERATED, 'Ipc.kt'), 'utf8');
const genWebview = readFileSync(join(GENERATED, 'RustWebView.kt'), 'utf8');
check(
  'the generated RustWebView.kt carries the destroy() record',
  (s) => /override fun destroy\(\)\s*\{\s*isDestroyed = true\s*super\.destroy\(\)/.test(s),
  genWebview,
  'class RustWebView { fun loadUrlMainThread(url: String) {} }'
);
check(
  'the generated Ipc.kt carries the guard before requestUrl',
  (s) => {
    const guard = s.indexOf('webView.isDestroyed');
    const read = s.indexOf('requestUrl(sourceOrigin, isMainFrame)');
    return guard !== -1 && read > guard;
  },
  genIpc,
  'body?.let { m -> val url = requestUrl(sourceOrigin, isMainFrame) }'
);

check(
  'the generated RustWebViewClient.kt carries the history guard',
  historyGuard,
  readFileSync(join(GENERATED, 'RustWebViewClient.kt'), 'utf8'),
  upstreamClient
);

console.log(failures === 0 ? '\nthe destroyed-WebView guard holds' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
