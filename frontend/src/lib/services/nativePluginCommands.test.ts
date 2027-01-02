import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CUSTOM_TABS_COMMAND_NAMES,
  CUSTOM_TABS_PLUGIN,
  customTabsCommand,
} from './customTabsCommands';
import { SPEECH_COMMAND_NAMES, SPEECH_PLUGIN, speechCommand } from './speechCommands';
import { KEYSTORE_COMMAND_NAMES, KEYSTORE_PLUGIN, keystoreCommand } from './keystoreCommands';
import {
  SYSTEM_COMPONENTS_COMMAND_NAMES,
  SYSTEM_COMPONENTS_PLUGIN,
  systemComponentsCommand,
} from './systemComponentsCommands';

/**
 * Cross-language contract guard for the Tauri plugins whose command names are built in TypeScript
 * (keystore, customtabs, and the Canari-patched commands of system-components). A `plugin:<name>|<command>` string is unchecked on
 * both sides: it compiles, lints and type-checks while resolving to nothing at runtime if either
 * side drifts. These tests read the Rust sources so a rename fails CI instead of silently
 * disabling biometrics or the Custom Tab (`openUrl` is not a fallback, see `auth.ts`).
 *
 * One `describe.each` row per plugin: the six cases are the same rule, so adding a plugin is a row,
 * not a copied file. (`galleryCommands.test.ts` has a different shape and stays apart.)
 */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

/** Every `ext` source under `rel`, concatenated (a plugin's native code may sit in subfolders). */
function readDirSources(rel: string, ext: string): string {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = `${dir}/${e.name}`;
      return e.isDirectory() ? walk(p) : p.endsWith(ext) ? [p] : [];
    });
  return walk(fileURLToPath(new URL(rel, import.meta.url)))
    .map((p) => readFileSync(p, 'utf8'))
    .join('\n');
}

interface PluginRow {
  label: string;
  pluginDir: string;
  /** The Tauri plugin name, which is the invoke prefix. */
  plugin: string;
  /** The Android class identifier register_android_plugin() takes - NOT an invoke prefix. */
  androidId: string;
  commandNames: Record<string, string>;
  /** Builds `plugin:<name>|<command>`; typed loosely so one table serves both plugins. */
  build: (name: never) => string;
  /** A command and its expected identifier. */
  sample: [string, string];
  /** The command used for the "not the Android class identifier" case. */
  otherSample: string;
}

const ROWS: PluginRow[] = [
  {
    label: 'keystore',
    pluginDir: '../../../src-tauri/patches/tauri-plugin-keystore/',
    plugin: KEYSTORE_PLUGIN,
    androidId: 'app.tauri.keystore',
    commandNames: KEYSTORE_COMMAND_NAMES,
    build: keystoreCommand,
    sample: ['hasKeyBytes', 'plugin:keystore|has_key_bytes'],
    otherSample: 'getKeyBytes',
  },
  {
    label: 'customtabs',
    pluginDir: '../../../src-tauri/plugins/tauri-plugin-customtabs/',
    plugin: CUSTOM_TABS_PLUGIN,
    androidId: 'app.tauri.customtabs',
    commandNames: CUSTOM_TABS_COMMAND_NAMES,
    build: customTabsCommand,
    sample: ['openCustomTab', 'plugin:customtabs|open_custom_tab'],
    otherSample: 'openCustomTab',
  },
  {
    label: 'speech',
    pluginDir: '../../../src-tauri/plugins/tauri-plugin-speech/',
    plugin: SPEECH_PLUGIN,
    androidId: 'app.tauri.speech',
    commandNames: SPEECH_COMMAND_NAMES,
    build: speechCommand,
    sample: ['transcribe', 'plugin:speech|transcribe'],
    otherSample: 'transcribe',
  },
  {
    label: 'system-components (Canari patch)',
    pluginDir: '../../../src-tauri/patches/tauri-plugin-system-components/',
    plugin: SYSTEM_COMPONENTS_PLUGIN,
    androidId: 'com.sosweetham.systemcomponents',
    commandNames: SYSTEM_COMPONENTS_COMMAND_NAMES,
    build: systemComponentsCommand,
    sample: ['setTabBarInteractive', 'plugin:system-components|set_tab_bar_interactive'],
    otherSample: 'setTabBarInteractive',
  },
];

describe.each(ROWS)('$label plugin command contract', (row) => {
  const libRs = read(`${row.pluginDir}src/lib.rs`);
  const buildRs = read(`${row.pluginDir}build.rs`);
  const commandsRs = read(`${row.pluginDir}src/commands.rs`);
  const jsCommands = Object.values(row.commandNames);
  const build = row.build as (name: string) => string;

  it('builds a fully-qualified identifier', () => {
    expect(build(row.sample[0])).toBe(row.sample[1]);
  });

  it('uses the Tauri plugin name, not the Android class identifier', () => {
    // The exact regression: the Android id is what register_android_plugin() takes, and using it
    // as the invoke prefix resolves no plugin at all.
    const registered = libRs.match(/Builder::new\("([^"]+)"\)/)?.[1];
    expect(registered).toBe(row.plugin);
    expect(build(row.otherSample)).not.toContain(row.androidId);
  });

  it('declares every JS-invoked command in generate_handler!', () => {
    const registered = [...libRs.matchAll(/commands::(\w+)/g)].map((m) => m[1]);
    for (const cmd of jsCommands) expect(registered).toContain(cmd);
  });

  it('defines every JS-invoked command as a #[command] fn', () => {
    for (const cmd of jsCommands) {
      expect(commandsRs).toMatch(new RegExp(`fn ${cmd}\\b`));
    }
  });

  it('lists every JS-invoked command in the build.rs ACL array', () => {
    // Missing here means the IPC boundary refuses the call even though the Rust fn exists.
    const acl = [...buildRs.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    for (const cmd of jsCommands) expect(acl).toContain(cmd);
  });

  it('grants every JS-invoked command, in the default set or explicitly in a capability', () => {
    const defaultToml = read(`${row.pluginDir}permissions/default.toml`);
    const capability = read('../../../src-tauri/capabilities/default.json');
    for (const cmd of jsCommands) {
      const allow = `allow-${cmd.replace(/_/g, '-')}`;
      expect(
        defaultToml.includes(allow) || capability.includes(`${row.plugin}:${allow}`),
        `${cmd} is granted nowhere`
      ).toBe(true);
    }
  });
});

/**
 * THE WEBVIEW CANNOT WRITE OR DELETE A KEYSTORE ENTRY (2026-10-22): on a phone the entry is the only
 * copy of the hardware-held at-rest key, and every mutation must go through the at-rest guard in the
 * app's Rust bridge. A grant here would be a path around that guard.
 */
describe('keystore mutations stay behind the at-rest guard', () => {
  const pluginDir = '../../../src-tauri/patches/tauri-plugin-keystore/';

  it('grants the plugin no store and no delete in its default set', () => {
    const permissions = read(`${pluginDir}permissions/default.toml`)
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(permissions).not.toMatch(/allow-store|allow-delete/);
  });

  // The app windows' side - every capability file, not only `default.json` - is held in
  // `tauriCapabilities.test.ts`, which already reads the whole directory.
});

/**
 * A command that reaches a platform is called by NAME from Rust (`run_mobile_plugin("openPaymentPage")`):
 * a Kotlin `@Command` or a Swift `@objc` method that drifted from it resolves to nothing at runtime, on
 * a phone only, while every build stays green.
 */
describe('customtabs native method names', () => {
  const dir = '../../../src-tauri/plugins/tauri-plugin-customtabs/';
  const mobileRs = read(`${dir}src/mobile.rs`);
  const names = [...mobileRs.matchAll(/run_mobile_plugin(?:_async)?\(\s*"(\w+)"/g)].map(
    (m) => m[1]
  );
  const kotlin = readDirSources(`${dir}android/src/main/java`, '.kt');
  const swift = readDirSources(`${dir}ios/Sources`, '.swift');

  it('calls the four native methods the app uses', () => {
    expect(names).toEqual([
      'signInLinkState',
      'openCustomTab',
      'openPaymentPage',
      'closePaymentPage',
    ]);
  });

  it.each(['openCustomTab', 'openPaymentPage', 'closePaymentPage', 'signInLinkState'])(
    'has a Kotlin @Command and a Swift @objc %s',
    (name) => {
      expect(kotlin).toMatch(new RegExp(`@Command\\s+fun ${name}\\(`));
      expect(swift).toMatch(new RegExp(`@objc (?:public )?func ${name}\\(`));
    }
  );
});

/** Same drift guard for the speech plugin: Rust calls the platform by name, so Kotlin and Swift must carry it. */
describe('speech native method names', () => {
  const dir = '../../../src-tauri/plugins/tauri-plugin-speech/';
  const mobileRs = read(`${dir}src/mobile.rs`);
  const names = [...mobileRs.matchAll(/run_mobile_plugin(?:_async)?\(\s*"(\w+)"/g)].map(
    (m) => m[1]
  );
  const kotlin = readDirSources(`${dir}android/src/main/java`, '.kt');
  const swift = readDirSources(`${dir}ios/Sources`, '.swift');

  it('calls the two native methods the app uses', () => {
    expect(names).toEqual(['availability', 'transcribe']);
  });

  it.each(['availability', 'transcribe'])('has a Kotlin @Command and a Swift @objc %s', (name) => {
    expect(kotlin).toMatch(new RegExp(`@Command\\s+fun ${name}\\(`));
    expect(swift).toMatch(new RegExp(`@objc (?:public )?func ${name}\\(`));
  });

  it('never names a network recogniser: on-device Android, on-device-only iOS', () => {
    expect(kotlin).toContain('createOnDeviceSpeechRecognizer');
    expect(kotlin).not.toMatch(/SpeechRecognizer\.createSpeechRecognizer/);
    expect(swift).toContain('requiresOnDeviceRecognition = true');
    expect(swift).toContain('supportsOnDeviceRecognition');
  });
});
