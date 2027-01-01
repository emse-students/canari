// Every command reachable from JS must be listed here: the ACL is generated from this list, and a
// command missing from it is rejected at the IPC boundary at runtime with no compile-time hint.
const COMMANDS: &[&str] = &[
    "append_video_chunk",
    "save_video",
    "discard_video",
    "open_app_settings",
    "camera_permission",
    "share_text",
    "share_staged",
    "discard_shared_out",
    "save_staged_document_as",
    "take_save_outcome",
    "save_staged_download",
    "open_download",
    "publish_share_targets",
    "clear_share_targets",
    "clear_conversation_shortcuts",
    "publish_group_pictures",
    "cache_group_picture",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
