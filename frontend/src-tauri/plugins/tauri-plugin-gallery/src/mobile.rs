use serde::{de::DeserializeOwned, Deserialize, Serialize};

use crate::commands::{DocumentSaved, DownloadSaved, OpenDownloadAnswer, PublishAnswer, ShareTarget};
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_gallery);

/// Registers the platform class: Kotlin `GalleryPlugin` (MediaStore, sharing shortcuts) on Android,
/// Swift `GalleryPlugin` (PHPhotoLibrary, `INSendMessageIntent` donations) on iOS.
pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<Gallery<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("app.tauri.gallery", "GalleryPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_gallery)?;
    Ok(Gallery(handle))
}

pub struct Gallery<R: Runtime>(PluginHandle<R>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveVideoPayload {
    path: String,
    name: String,
    mime: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShareTextPayload {
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShareFilePayload {
    path: String,
    mime: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveDownloadPayload {
    path: String,
    name: String,
    mime: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveDocumentPayload {
    id: String,
    path: String,
    name: String,
    mime: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TakeOutcomePayload {
    id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenDownloadPayload {
    uri: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PublishShareTargetsPayload {
    targets: Vec<ShareTarget>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PublishGroupPicturesPayload {
    pictures: std::collections::HashMap<String, String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheGroupPicturePayload {
    media_id: String,
    data: String,
}

/// How many group pictures the platform holds after a statement (`publish_group_pictures`).
#[derive(Serialize, Deserialize)]
pub struct GroupPicturesHeld {
    pub held: u32,
}

/// The OS's answer for the camera permission (`camera_permission`): `granted`, `denied`, `prompt`
/// or `unknown` (the plugin could not say).
#[derive(Serialize, Deserialize)]
pub struct CameraPermission {
    pub state: String,
}

/// How many suggestions were removed (`clear_share_targets`).
#[derive(Serialize, Deserialize)]
pub struct ClearOutcome {
    pub removed: u32,
}

/// What the platform answered: `saved`, or `denied` when the member refused the gallery access iOS
/// asks for. Android needs no permission to ADD to the gallery (API 29+, and `WRITE_EXTERNAL_STORAGE`
/// on 28), so it never answers `denied`.
#[derive(Serialize, Deserialize)]
pub struct SaveOutcome {
    pub status: String,
}

impl<R: Runtime> Gallery<R> {
    pub fn save_video(
        &self,
        path: String,
        name: String,
        mime: String,
    ) -> crate::Result<SaveOutcome> {
        self.0
            .run_mobile_plugin("saveVideo", SaveVideoPayload { path, name, mime })
            .map_err(Into::into)
    }

    pub fn share_text(&self, text: String) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("shareText", ShareTextPayload { text })
            .map_err(Into::into)
    }

    pub fn share_file(&self, path: String, mime: String) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("shareFile", ShareFilePayload { path, mime })
            .map_err(Into::into)
    }

    /// Android only: opens the save picker for the file at `path` and copies it into the document
    /// the member picks, surviving the process (`save_staged_document_as`). ASYNC: the picker may
    /// stay open for minutes, and a blocking call would hold a runtime thread the whole time.
    pub async fn save_document_as(
        &self,
        id: String,
        path: String,
        name: String,
        mime: String,
    ) -> crate::Result<DocumentSaved> {
        self.0
            .run_mobile_plugin_async("saveDocumentAs", SaveDocumentPayload { id, path, name, mime })
            .await
            .map_err(Into::into)
    }

    /// Android only: what became of a save whose page was gone (`take_save_outcome`), taken once.
    pub fn take_save_outcome(&self, id: Option<String>) -> crate::Result<DocumentSaved> {
        self.0
            .run_mobile_plugin("takeSaveOutcome", TakeOutcomePayload { id })
            .map_err(Into::into)
    }

    /// Android only: saves the file at `path` into the shared Downloads collection through
    /// `MediaStore.Downloads` (`save_staged_download`); answers `unsupported` below Android 10.
    pub fn save_download(
        &self,
        path: String,
        name: String,
        mime: String,
    ) -> crate::Result<DownloadSaved> {
        self.0
            .run_mobile_plugin("saveDownload", SaveDownloadPayload { path, name, mime })
            .map_err(Into::into)
    }

    /// Android only: views the Downloads row `uri` with the app that handles its type (`open_download`).
    pub fn open_download(&self, uri: String) -> crate::Result<OpenDownloadAnswer> {
        self.0
            .run_mobile_plugin("openDownload", OpenDownloadPayload { uri })
            .map_err(Into::into)
    }

    pub fn publish_share_targets(&self, targets: Vec<ShareTarget>) -> crate::Result<PublishAnswer> {
        self.0
            .run_mobile_plugin(
                "publishShareTargets",
                PublishShareTargetsPayload { targets },
            )
            .map_err(Into::into)
    }

    pub fn clear_share_targets(&self) -> crate::Result<ClearOutcome> {
        self.0
            .run_mobile_plugin("clearShareTargets", ())
            .map_err(Into::into)
    }

    pub fn clear_conversation_shortcuts(&self) -> crate::Result<ClearOutcome> {
        self.0
            .run_mobile_plugin("clearConversationShortcuts", ())
            .map_err(Into::into)
    }

    pub fn publish_group_pictures(
        &self,
        pictures: std::collections::HashMap<String, String>,
    ) -> crate::Result<GroupPicturesHeld> {
        self.0
            .run_mobile_plugin(
                "publishGroupPictures",
                PublishGroupPicturesPayload { pictures },
            )
            .map_err(Into::into)
    }

    pub fn cache_group_picture(
        &self,
        media_id: String,
        data: String,
    ) -> crate::Result<GroupPicturesHeld> {
        self.0
            .run_mobile_plugin(
                "cacheGroupPicture",
                CacheGroupPicturePayload { media_id, data },
            )
            .map_err(Into::into)
    }

    pub fn camera_permission(&self) -> crate::Result<CameraPermission> {
        self.0
            .run_mobile_plugin("cameraPermission", ())
            .map_err(Into::into)
    }

    pub fn open_app_settings(&self) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("openAppSettings", ())
            .map_err(Into::into)
    }
}
