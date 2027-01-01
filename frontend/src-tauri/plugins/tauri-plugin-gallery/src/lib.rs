//! The phone's own gallery, for CanaReels (decision C6): a member saves their reel before the
//! server deletes it, and the camera's "denied" state opens the app's settings page it names.
//!
//! The decrypted video is STAGED into the app cache in base64 chunks (`append_video_chunk`) - on
//! Android every IPC call is JSON through `postMessage`, so neither a raw body nor one huge argument
//! is an option - then `save_video` hands that file to the platform (`MediaStore` in `Movies/Canari`
//! on Android, `PHPhotoLibrary` in add-only mode on iOS) and removes it; `discard_video` removes it
//! when the save stops before that. `open_app_settings` opens this app's page in the system
//! settings, where a refused camera, microphone or photo permission is given back.
//!
//! The same staging serves the system SHARE sheet: `share_staged` moves a staged file into the
//! cache's `share_out/` directory and opens the sheet on it (Android `ACTION_SEND` through the app's
//! FileProvider, iOS `UIActivityViewController`), and `share_text` opens it on a text. See
//! `docs/wiki/frontend/share-out.md`.
//!
//! It serves the SAVE dialog too, on Android: `save_staged_document_as` opens the picker and copies a staged file into the
//! document `ACTION_CREATE_DOCUMENT` created, through the provider's own stream and through the process being killed behind the picker (`take_save_outcome` tells what a dead page missed), because the
//! `plugin-fs` write detaches the descriptor and the provider records a size of 0
//! (`utils/fileDownload.ts`). `save_staged_download` writes into the shared Downloads collection
//! instead, with no dialog at all (`MediaStore.Downloads`, Android 10+): the dialog is another
//! activity, which ends the process of an app holding a one-time microphone or camera grant.
//!
//! And the conversations the share sheet SUGGESTS (sharing lot S5), on both phones:
//! `publish_share_targets` replaces them (Android sharing shortcuts, iOS `INSendMessageIntent`
//! donations), `clear_share_targets` removes them at sign-out, and
//! `clear_conversation_shortcuts` removes what the message notifications handed the system then too
//! (Android conversation shortcuts, iOS communication-notification donations). See
//! `docs/wiki/frontend/sharing.md`.
#[cfg(mobile)]
use tauri::Manager;
use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

#[cfg(mobile)]
mod mobile;

mod commands;
mod error;

pub use error::{Error, Result};

#[cfg(mobile)]
use mobile::Gallery;

/// Access to the platform half of the plugin. Mobile only.
#[cfg(mobile)]
pub trait GalleryExt<R: Runtime> {
    fn gallery(&self) -> &Gallery<R>;
}

#[cfg(mobile)]
impl<R: Runtime, T: Manager<R>> GalleryExt<R> for T {
    fn gallery(&self) -> &Gallery<R> {
        self.state::<Gallery<R>>().inner()
    }
}

/// Initializes the plugin. Registered on desktop too, where saving and the settings page reject
/// with `Error::Unsupported`: the frontend reaches them only on a phone (`isMobileTauriRuntime()`).
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("gallery")
        .invoke_handler(tauri::generate_handler![
            commands::append_video_chunk,
            commands::save_video,
            commands::discard_video,
            commands::open_app_settings,
            commands::camera_permission,
            commands::share_text,
            commands::share_staged,
            commands::discard_shared_out,
            commands::save_staged_document_as,
            commands::take_save_outcome,
            commands::save_staged_download,
            commands::open_download,
            commands::publish_share_targets,
            commands::clear_share_targets,
            commands::clear_conversation_shortcuts,
            commands::publish_group_pictures,
            commands::cache_group_picture
        ])
        .setup(|_app, _api| {
            commands::sweep_staged(_app);
            #[cfg(mobile)]
            {
                let gallery = mobile::init(_app, _api)?;
                _app.manage(gallery);
            }
            Ok(())
        })
        .build()
}
