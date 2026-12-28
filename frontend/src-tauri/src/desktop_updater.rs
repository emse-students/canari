//! Desktop self-update (Windows, Linux AppImage, macOS), from a signed manifest on the GitHub release.
//!
//! WHY (owner, 2026-11-27, docs/wiki/desktop-app.md#updates): the desktop apps are distributed
//! unsigned and have no store, so nothing else ever moves an installed client to the next version.
//! The updater plugin verifies every download against the public key in `tauri.conf.json`
//! (`plugins.updater.pubkey`), whose private half signs the build in CI (`TAURI_SIGNING_PRIVATE_KEY`).
//!
//! THE SHAPE, deliberately small: a check shortly after launch and then every [`CHECK_INTERVAL`]
//! downloads the update in the background and VERIFIES it, then arms one tray item. Nothing is
//! installed behind the user's back: installing closes the app (the Windows installer exits the
//! process), and a closed app drops the chat socket and the notifications. The user chooses the
//! moment, from the tray.
//!
//! WHEN IT STAYS OFF, and says why at INFO (never silently):
//! - a PRE-RELEASE build: the manifest endpoint is the latest STABLE release, which would move a
//!   dev-estate alpha onto production, so only a stable follows it;
//! - no public key in the configuration (a dev build, or a repository where the key is not set yet);
//! - a Linux `.deb` install: only an AppImage can replace itself.

use std::sync::Mutex;
use std::time::Duration;

use tauri::menu::MenuItem;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Tray item id, matched by the tray's menu handler in `lib.rs`.
pub const MENU_ID: &str = "install_update";

/// First check after launch: the app is busy opening its databases and its socket first.
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(60);
/// A running desktop app lives for days in the tray, so it re-checks.
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

/// Why self-update does not run in this build.
#[derive(Debug, PartialEq, Eq)]
pub enum Disabled {
    /// A pre-release build never follows the stable channel.
    PreRelease,
    /// `plugins.updater.pubkey` is empty.
    NoPublicKey,
    /// Linux, but not running from an AppImage.
    LinuxPackage,
}

impl Disabled {
    /// The sentence logged when the updater stays off.
    pub fn reason(&self) -> &'static str {
        match self {
            Disabled::PreRelease => {
                "this is a pre-release build, which never follows the stable channel"
            }
            Disabled::NoPublicKey => "no updater public key is configured in tauri.conf.json",
            Disabled::LinuxPackage => {
                "this Linux install is not an AppImage, which cannot replace itself"
            }
        }
    }
}

/// Decides whether this build may self-update. Pure, so the three refusals are tested.
pub fn disabled_reason(version: &str, pubkey: &str, linux_not_appimage: bool) -> Option<Disabled> {
    log::debug!( // log-safe: an app version number, a boolean or an updater/IO error of this crate's own calls, never user content.
        "[Updater] disabled_reason version={version} pubkey_set={} linux_not_appimage={linux_not_appimage}",
        !pubkey.trim().is_empty()
    );
    if version.contains('-') {
        return Some(Disabled::PreRelease);
    }
    if pubkey.trim().is_empty() {
        return Some(Disabled::NoPublicKey);
    }
    if linux_not_appimage {
        return Some(Disabled::LinuxPackage);
    }
    None
}

/// The tray label while nothing is waiting.
pub const LABEL_IDLE: &str = "Canari est à jour";

/// The tray label once a verified update waits for the user's go.
pub fn label_ready(version: &str) -> String {
    format!("Installer la version {version} et redémarrer")
}

/// A downloaded and signature-verified update, held until the user chooses to install it.
struct Pending {
    update: Update,
    bytes: Vec<u8>,
}

/// The slot the tray item installs from.
#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Pending>>);

/// The public key from `plugins.updater.pubkey`, empty when absent.
fn configured_pubkey(app: &AppHandle) -> String {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string()
}

/// Starts the background check loop. Call once, from `setup`, with the tray's update item.
pub fn start(app: &AppHandle, item: MenuItem<Wry>) {
    let version = app.package_info().version.to_string();
    let pubkey = configured_pubkey(app);
    #[cfg(target_os = "linux")]
    let linux_not_appimage = app.env().appimage.is_none();
    #[cfg(not(target_os = "linux"))]
    let linux_not_appimage = false;
    log::info!("[Updater] start version={version}"); // log-safe: an app version number, a boolean or an updater/IO error of this crate's own calls, never user content.
    if let Some(why) = disabled_reason(&version, &pubkey, linux_not_appimage) {
        log::info!("[Updater] self-update is off: {}", why.reason());
        return;
    }
    app.manage(PendingUpdate::default());
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK_DELAY).await;
        loop {
            if let Err(e) = check_and_download(&handle, &item).await {
                // Offline, a manifest without this platform, a bad signature: all end here, and the
                // next tick tries again. A bad signature is the one that must be read.
                log::warn!("[Updater] check failed: {e}");
            }
            tokio::time::sleep(CHECK_INTERVAL).await;
        }
    });
}

/// One pass: ask the manifest, and when a newer version exists download and verify it.
async fn check_and_download(app: &AppHandle, item: &MenuItem<Wry>) -> Result<(), String> {
    log::info!("[Updater] checking for an update");
    let updater = app.updater().map_err(|e| format!("updater build: {e}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("manifest: {e}"))?
    else {
        log::info!("[Updater] already on the latest version");
        return Ok(());
    };
    let state = app.state::<PendingUpdate>();
    let already = state
        .0
        .lock()
        .map_err(|_| "pending slot poisoned".to_string())?
        .as_ref()
        .is_some_and(|p| p.update.version == update.version);
    if already {
        log::info!(
            // log-safe: an app version number, a boolean or an updater/IO error of this crate's own calls, never user content.
            "[Updater] version {} is already downloaded and waiting",
            update.version
        );
        return Ok(());
    }
    log::info!(
        // log-safe: an app version number, a boolean or an updater/IO error of this crate's own calls, never user content.
        "[Updater] version {} is available, downloading",
        update.version
    );
    // The signature is verified INSIDE `download`: bytes that reach the slot are authentic.
    let bytes = update
        .download(
            |_, _| {},
            || log::info!("[Updater] download finished, verifying"),
        )
        .await
        .map_err(|e| format!("download of {}: {e}", update.version))?;
    let version = update.version.clone();
    *state
        .0
        .lock()
        .map_err(|_| "pending slot poisoned".to_string())? = Some(Pending { update, bytes });
    if let Err(e) = item
        .set_text(label_ready(&version))
        .and_then(|_| item.set_enabled(true))
    {
        log::error!("[Updater] the tray item could not be armed: {e}");
    }
    log::info!("[Updater] version {version} verified and ready"); // log-safe: an app version number, a boolean or an updater/IO error of this crate's own calls, never user content.
    Ok(())
}

/// Installs the waiting update. Windows: the installer closes the app and relaunches it.
/// Elsewhere the app restarts itself once the files are replaced.
pub fn install_pending(app: &AppHandle) {
    log::info!("[Updater] install requested");
    let Some(state) = app.try_state::<PendingUpdate>() else {
        log::warn!("[Updater] install requested but self-update is off in this build");
        return;
    };
    let pending = match state.0.lock() {
        Ok(mut slot) => slot.take(),
        Err(_) => {
            log::error!("[Updater] pending slot poisoned, nothing to install");
            return;
        }
    };
    let Some(pending) = pending else {
        log::warn!("[Updater] install requested with nothing downloaded");
        return;
    };
    match pending.update.install(&pending.bytes) {
        Ok(()) => {
            log::info!("[Updater] installed {}", pending.update.version); // log-safe: an app version number, a boolean or an updater/IO error of this crate's own calls, never user content.
            #[cfg(not(windows))]
            app.restart();
        }
        Err(e) => {
            log::error!(
                // log-safe: an app version number, a boolean or an updater/IO error of this crate's own calls, never user content.
                "[Updater] install of {} failed: {e}",
                pending.update.version
            );
            // Put it back: the user may try again from the tray.
            if let Ok(mut slot) = state.0.lock() {
                *slot = Some(pending);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IGtleQ==";

    #[test]
    fn a_stable_with_a_key_updates() {
        assert_eq!(disabled_reason("1.12.6", KEY, false), None);
    }

    #[test]
    fn a_pre_release_never_follows_the_stable_channel() {
        assert_eq!(
            disabled_reason("1.12.6-alpha.1", KEY, false),
            Some(Disabled::PreRelease)
        );
    }

    #[test]
    fn no_key_means_off_and_not_a_dead_updater() {
        assert_eq!(
            disabled_reason("1.12.6", "", false),
            Some(Disabled::NoPublicKey)
        );
        assert_eq!(
            disabled_reason("1.12.6", "  \n", false),
            Some(Disabled::NoPublicKey)
        );
    }

    #[test]
    fn a_deb_install_cannot_replace_itself() {
        assert_eq!(
            disabled_reason("1.12.6", KEY, true),
            Some(Disabled::LinuxPackage)
        );
    }

    #[test]
    fn the_pre_release_refusal_wins_over_the_missing_key() {
        // An alpha built before the key exists must say "pre-release", the stable reason to stay off.
        assert_eq!(
            disabled_reason("1.12.6-alpha.1", "", false),
            Some(Disabled::PreRelease)
        );
    }

    #[test]
    fn the_ready_label_names_the_version() {
        assert_eq!(
            label_ready("1.12.7"),
            "Installer la version 1.12.7 et redémarrer"
        );
    }
}
