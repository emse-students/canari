// Every command reachable from JS must be listed here: the ACL is generated from this list, and a
// command missing from it is rejected at the IPC boundary at runtime with no compile-time hint.
const COMMANDS: &[&str] = &[
    "speech_availability",
    "transcribe",
    "speech_kit_status",
    "speech_kit_download",
    "speech_kit_cancel",
    "speech_kit_remove",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
