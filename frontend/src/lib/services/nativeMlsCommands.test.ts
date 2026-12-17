import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  NATIVE_MLS_COMMANDS,
  NATIVE_MLS_COMMANDS_NOT_USED_BY_THE_PORT,
  NATIVE_MLS_NOT_STRUCTURAL_COMMANDS,
  NATIVE_MLS_STRUCTURAL_COMMANDS,
  type NativeCommandClass,
} from './nativeMlsCommands';

/**
 * THE LIST OF NATIVE COMMANDS AND THEIR HAND-OFF CLASS CANNOT DRIFT.
 *
 * A type already refuses an unclassified command in `TauriMlsService.native`. These tests close what
 * a type cannot see: a raw `invoke` that goes round the door, a Rust command added to `mls.rs` that
 * nobody classified, a name that Rust does not register (a typo, a removed command), and a Rust
 * command of an advancing class that forgot the native counter.
 */
const root = resolve(__dirname, '../../..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

const portSource = read('src/lib/services/TauriMlsService.ts');
const mlsRs = read('src-tauri/src/commands/mls.rs');
const libRs = read('src-tauri/src/lib.rs');

/** The source with comment lines removed, so a docblock naming `invoke(` is not a call. */
const code = (source: string): string =>
  source
    .split('\n')
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    .join('\n');

describe('the native command table', () => {
  it('the port has no raw invoke: every command goes through `native`', () => {
    const raw = [...code(portSource).matchAll(/(?<![\w.`'])invoke\s*[<(]/g)];
    // The one call inside `native` itself.
    expect(raw).toHaveLength(1);
    expect(code(portSource)).toMatch(/const run = invoke<T>\(command, args\);/);
  });

  it('every command the port names is classified', () => {
    const named = [
      ...code(portSource).matchAll(/this\.native(?:<[\s\S]*?>)?\(\s*([A-Za-z_']+)/g),
    ].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(40);
    for (const arg of named) {
      if (arg === 'DELETE_DEVICE_KEY_COMMAND') continue;
      const name = arg.replace(/'/g, '');
      expect(NATIVE_MLS_COMMANDS, `unclassified native command ${name}`).toHaveProperty(name);
    }
  });

  it('every command of commands/mls.rs is classified or declared unused by the port', () => {
    const rustCommands = [
      ...mlsRs.matchAll(/#\[tauri::command\]\s*pub\(crate\) (?:async )?fn (\w+)/g),
    ].map((m) => m[1]);
    expect(rustCommands.length).toBeGreaterThan(50);
    const unused = new Set<string>(NATIVE_MLS_COMMANDS_NOT_USED_BY_THE_PORT);
    for (const name of rustCommands) {
      expect(
        name in NATIVE_MLS_COMMANDS || unused.has(name),
        `commands/mls.rs has an unclassified command: ${name} - add it to NATIVE_MLS_COMMANDS with a class (or to NATIVE_MLS_COMMANDS_NOT_USED_BY_THE_PORT)`
      ).toBe(true);
    }
  });

  it('every classified command is registered with Tauri', () => {
    const handler = libRs.slice(libRs.indexOf('generate_handler!'));
    for (const name of Object.keys(NATIVE_MLS_COMMANDS)) {
      expect(handler, `${name} is classified but not in generate_handler!`).toMatch(
        new RegExp(`\\b${name}\\b`)
      );
    }
  });

  it('a command that advances state names itself to the native hand-off counter, and only those do', () => {
    const advancing = new Set<NativeCommandClass>(['parks', 'serialized', 'export']);
    const counted = new Set(
      [...mlsRs.matchAll(/note_foreground_advance\("(\w+)"\)/g)].map((m) => m[1])
    );
    const inMlsRs = new Set(
      [...mlsRs.matchAll(/#\[tauri::command\]\s*pub\(crate\) (?:async )?fn (\w+)/g)].map(
        (m) => m[1]
      )
    );
    for (const [name, cls] of Object.entries(NATIVE_MLS_COMMANDS)) {
      if (!inMlsRs.has(name)) continue;
      expect(
        counted.has(name),
        `${name} (${cls}) ${advancing.has(cls) ? 'advances state but has no note_foreground_advance' : 'is counted though it is not an advancing command'}`
      ).toBe(advancing.has(cls));
    }
    for (const name of counted) {
      expect(name in NATIVE_MLS_COMMANDS, `${name} is counted but unclassified`).toBe(true);
    }
  });

  it('every gated command says whether it is a structural change: the persister is marked dirty by construction', () => {
    const gated = Object.entries(NATIVE_MLS_COMMANDS)
      .filter(([, c]) => c === 'parks' || c === 'serialized')
      .map(([name]) => name)
      .sort();
    const structural = [...NATIVE_MLS_STRUCTURAL_COMMANDS] as string[];
    const not = [...NATIVE_MLS_NOT_STRUCTURAL_COMMANDS] as string[];
    expect([...structural, ...not].sort()).toEqual(gated);
    expect(new Set([...structural, ...not]).size).toBe(structural.length + not.length);
  });
});
