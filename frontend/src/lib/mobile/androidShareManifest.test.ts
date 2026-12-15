import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * CANARI IS A SHARE TARGET ON ANDROID, AND ONLY THE HAND-MAINTAINED MANIFEST SAYS SO.
 *
 * `tauri android init` regenerates the manifest from a template that has no SEND filter, and the
 * app keeps building without it: Canari just silently disappears from every "Partager" sheet. This
 * pins the filter on the activity that handles it (`MainActivity` -> `IncomingShare`), with the
 * kinds of content the page knows how to offer.
 *
 * Comments are stripped first: a commented tag is not a tag.
 */
const here = dirname(fileURLToPath(import.meta.url));
const MANIFEST = resolve(here, '../../../src-tauri/gen/android/app/src/main/AndroidManifest.xml');

function withoutComments(xml: string): string {
  return xml
    .split('<!--')
    .map((chunk, i) => (i === 0 ? chunk : chunk.slice(chunk.indexOf('-->') + 3)))
    .join('');
}

const manifest = withoutComments(readFileSync(MANIFEST, 'utf8'));

/** The `<activity>` element declaring MainActivity, up to its closing tag. */
function mainActivity(): string {
  const start = manifest.indexOf('android:name=".MainActivity"');
  expect(start).toBeGreaterThan(-1);
  const open = manifest.lastIndexOf('<activity', start);
  const close = manifest.indexOf('</activity>', start);
  return manifest.slice(open, close);
}

/** The intent-filter of MainActivity that carries the SEND action. */
function shareFilter(): string {
  const activity = mainActivity();
  const filters = activity.split('<intent-filter').slice(1);
  const share = filters.find((f) => f.includes('android.intent.action.SEND"'));
  expect(share, 'MainActivity has no SEND intent-filter').toBeDefined();
  return share ?? '';
}

describe('AndroidManifest makes Canari a share target', () => {
  it('takes SEND and SEND_MULTIPLE on MainActivity, in the DEFAULT category', () => {
    const filter = shareFilter();
    expect(filter).toMatch(/android\.intent\.action\.SEND_MULTIPLE/);
    expect(filter).toMatch(/android\.intent\.category\.DEFAULT/);
  });

  it.each(['text/*', 'image/*', 'video/*', 'audio/*', 'application/*'])('accepts %s', (mime) => {
    expect(shareFilter()).toContain(`android:mimeType="${mime}"`);
  });

  it('keeps MainActivity single-task, so a share reaches the running page through onNewIntent', () => {
    expect(mainActivity()).toMatch(/android:launchMode="singleTask"/);
  });
});

/**
 * The copies are made in ONE directory and read through ONE allowlist, written in two languages.
 * On Android the picked-file commands' other roots are the EXTERNAL cache and the process temp
 * directory, not the app cache the copies land in: if the two names drift apart, every shared file
 * is refused by the page with no build failing - which is how this was first written (2026-10-21).
 */
describe('the shared inbox is the directory the picked-file commands allow', () => {
  const kotlin = readFileSync(
    resolve(
      here,
      '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/IncomingShare.kt'
    ),
    'utf8'
  );
  const rust = readFileSync(
    resolve(here, '../../../src-tauri/src/commands/picked_files.rs'),
    'utf8'
  );

  it('names the same directory on both sides, under the app cache', () => {
    const copiedInto = /INBOX_DIR = "([^"]+)"/.exec(kotlin)?.[1];
    const allowed = /const SHARED_INBOX: &str = "([^"]+)";/.exec(rust)?.[1];
    expect(copiedInto).toBeDefined();
    expect(allowed).toBe(copiedInto);
    expect(kotlin).toMatch(/File\(context\.cacheDir, INBOX_DIR\)/);
    expect(rust).toMatch(/app_cache_dir\(\)\.ok\(\)\?\.join\(SHARED_INBOX\)/);
  });

  it('reads the share epoch from the file the sign-out advances', () => {
    const handoff = readFileSync(
      resolve(here, '../../../src-tauri/src/commands/handoff.rs'),
      'utf8'
    );
    const read = /EPOCH_FILE = "([^"]+)"/.exec(kotlin)?.[1];
    const advanced = /const SHARE_EPOCH_FILE: &str = "([^"]+)";/.exec(handoff)?.[1];
    expect(read).toBeDefined();
    expect(advanced).toBe(read);
    expect(kotlin).toMatch(/File\(MlsContextLoader\.tauriDataDir\(context\), EPOCH_FILE\)/);
  });
});

/**
 * A message shared OUT of Canari and picked back INTO Canari in the system sheet arrives as a
 * `content://` URI of Canari's OWN FileProvider, which the capture refuses as a confused deputy -
 * every one, until 2026-12-03, when "Partager" -> a Canari conversation lost every attachment
 * ("1 élément partagé n'a pas pu être repris", read on the Mi 9T). The capture now takes back
 * exactly `<package>.fileprovider/share_out/<token>/<name>` (`ShareRules.sharedOutToken`), and only
 * under the token `share_staged` recorded for the share it is making, consumed on use
 * (`claimSharedOut`). So the directory the gallery plugin stages into, the FileProvider root
 * exposing it and the root the rule names must be one name, and the token file the plugin writes
 * the one the capture reads - under the one authority the manifest declares.
 */
describe('a file Canari shared out is the one own URI the capture takes back', () => {
  const rules = readFileSync(
    resolve(
      here,
      '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/share/ShareRules.kt'
    ),
    'utf8'
  );
  const capture = readFileSync(
    resolve(
      here,
      '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/IncomingShare.kt'
    ),
    'utf8'
  );
  const staged = readFileSync(
    resolve(here, '../../../src-tauri/plugins/tauri-plugin-gallery/src/commands.rs'),
    'utf8'
  );
  const paths = withoutComments(
    readFileSync(resolve(MANIFEST, '../res/xml/file_paths.xml'), 'utf8')
  );

  it('names the same root as the staging directory and the FileProvider path', () => {
    const root = /const val SHARE_OUT_ROOT = "([^"]+)"/.exec(rules)?.[1];
    expect(root).toBeDefined();
    expect(/const SHARE_OUT_DIR: &str = "([^"]+)";/.exec(staged)?.[1]).toBe(root);
    expect(paths).toContain(`<cache-path name="${root}" path="${root}/" />`);
  });

  it('reads the token from the file share_staged writes, outside every FileProvider path', () => {
    const read = /const val SHARE_OUT_TOKEN_FILE = "([^"]+)"/.exec(rules)?.[1];
    expect(read).toBeDefined();
    expect(/const SHARE_OUT_TOKEN_FILE: &str = "([^"]+)";/.exec(staged)?.[1]).toBe(read);
    expect(capture).toMatch(/File\(context\.cacheDir, ShareRules\.SHARE_OUT_TOKEN_FILE\)/);
    // No `cache-path` exposes the cache root, where the token lives.
    for (const m of paths.matchAll(/<cache-path[^>]*path="([^"]*)"/g)) {
      expect(m[1], 'a FileProvider path exposes the whole cache').not.toMatch(/^\.?\/?$/);
    }
  });

  it('allows it under the one authority the manifest declares, and asks before refusing an own URI', () => {
    expect(manifest).toMatch(/android:authorities="\$\{applicationId\}\.fileprovider"/);
    expect(rules).toMatch(/authority != "\$packageName\.fileprovider"/);
    expect(capture).toMatch(
      /isOwnAuthority\(uri\.authority, context\.packageName\)\) \{\s*val token = ShareRules\.sharedOutToken\(/
    );
    expect(capture).toMatch(/if \(!claimSharedOut\(context, token, index\)\) return null/);
  });

  /*
   * A COLD START BY THE SHARE INTENT MUST NOT LOSE THE TOKEN (reviews of #4413). The gallery
   * plugin's setup runs on tao's `main` thread, spawned from `super.onCreate` and unordered against
   * the capture, so on Android it must not empty `share_out/`. The activity does, at its FIRST
   * resume: a task recreated from recents runs `onCreate` with its OLD intent and receives the share
   * through `onNewIntent`, which Android delivers before `onResume`, so by then every door a share
   * comes in by has told the gate (`SharedOutGateTest` plays both lifecycles).
   */
  it('empties the last share out at the first resume, after both share doors, never from the plugin setup', () => {
    expect(staged).toMatch(
      /const SWEEP_SHARE_OUT_AT_LAUNCH: bool = !cfg!\(target_os = "android"\);/
    );
    expect(staged).toMatch(/sweep_cache\(&dir, SWEEP_SHARE_OUT_AT_LAUNCH\);/);
    const activity = readFileSync(
      resolve(
        here,
        '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/MainActivity.kt'
      ),
      'utf8'
    );
    const body = (name: string): string => {
      const start = activity.indexOf(`override fun ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      const end = activity.indexOf('\n    override fun ', start + 1);
      return activity.slice(start, end === -1 ? undefined : end);
    };
    // Both doors capture; neither empties `share_out/`.
    for (const door of ['onCreate', 'onNewIntent']) {
      expect(body(door), door).toMatch(/IncomingShare\.capture\(this, intent\)/);
      expect(body(door), door).not.toMatch(/sweepSharedOutOnce|emptySharedOut/);
    }
    expect(body('onResume')).toMatch(/IncomingShare\.sweepSharedOutOnce\(this\)/);
    // The capture tells the gate on the caller's thread, before its copy thread starts.
    const captureStart = capture.indexOf('fun capture(');
    expect(captureStart).toBeGreaterThan(-1);
    const captureFn = capture.slice(captureStart, capture.indexOf('Thread {', captureStart));
    expect(captureFn).toMatch(/sharedOutGate\.captureBegan\(\)/);
    // The gate's EMPTY alone reaches the deletion.
    expect(capture).toMatch(
      /SharedOutGate\.Decision\.EMPTY -> \{\}\s*\}\s*val kept = ShareRules\.emptySharedOut\(context\.cacheDir\)/
    );
    expect(capture.match(/ShareRules\.emptySharedOut\(/g)).toHaveLength(1);
  });
});
