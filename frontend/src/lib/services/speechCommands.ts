/**
 * Command names for the direct JS -> Rust call into `tauri-plugin-speech` (the phone's OFFLINE speech
 * engines: the system recogniser, or TinyASR where the system has none). The prefix is the Tauri plugin
 * name (`Builder::new("speech")`), NOT the Android class identifier (`app.tauri.speech`), and each
 * command must be in the plugin's `build.rs` COMMANDS. `nativePluginCommands.test.ts` pins both against
 * the Rust sources.
 */

/** Tauri plugin name - the prefix of the commands below. */
export const SPEECH_PLUGIN = 'speech';

/** Rust command names (snake_case, as declared in the plugin's `generate_handler!`). */
export const SPEECH_COMMAND_NAMES = {
  speechAvailability: 'speech_availability',
  transcribe: 'transcribe',
  speechKitStatus: 'speech_kit_status',
  speechKitDownload: 'speech_kit_download',
  speechKitCancel: 'speech_kit_cancel',
  speechKitRemove: 'speech_kit_remove',
} as const;

/** Fully-qualified `invoke()` identifier for a speech command. */
export function speechCommand(name: keyof typeof SPEECH_COMMAND_NAMES): string {
  return `plugin:${SPEECH_PLUGIN}|${SPEECH_COMMAND_NAMES[name]}`;
}
