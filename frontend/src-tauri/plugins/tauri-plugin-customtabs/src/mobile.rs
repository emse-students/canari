use serde::{de::DeserializeOwned, Serialize};
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::{OpenCustomTabResponse, SignInLinkState};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_customtabs);

/// Registers the platform plugin class: Kotlin `CustomTabsPlugin` (Chrome Custom Tabs) on
/// Android, Swift `CustomTabsPlugin` (`ASWebAuthenticationSession`) on iOS.
pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<CustomTabs<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("app.tauri.customtabs", "CustomTabsPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_customtabs)?;
    Ok(CustomTabs(handle))
}

/// Access to the Custom Tabs / ASWebAuthenticationSession API.
pub struct CustomTabs<R: Runtime>(PluginHandle<R>);

#[derive(Serialize)]
struct OpenCustomTabPayload {
    url: String,
    /// The `https` return the iOS session watches for; absent for our own scheme.
    #[serde(rename = "callbackUrl", skip_serializing_if = "Option::is_none")]
    callback_url: Option<String>,
}

#[derive(Serialize)]
struct SignInLinkPayload {
    host: String,
}

impl<R: Runtime> CustomTabs<R> {
    /// Whether the system verified `host` as an App Link of this install.
    pub async fn sign_in_link_state(&self, host: String) -> crate::Result<SignInLinkState> {
        self.0
            .run_mobile_plugin_async("signInLinkState", SignInLinkPayload { host })
            .await
            .map_err(Into::into)
    }

    /// Opens `url` in a Chrome Custom Tab (Android) or an ASWebAuthenticationSession (iOS) and
    /// answers how it ended ([`crate::CustomTabOutcome`]).
    ///
    /// ASYNC ON PURPOSE: on iOS the answer comes when the sheet goes away - a sign-in can hold it
    /// for minutes - and the blocking `run_mobile_plugin` would pin a runtime worker that long.
    pub async fn open_custom_tab(
        &self,
        url: String,
        callback_url: Option<String>,
    ) -> crate::Result<OpenCustomTabResponse> {
        self.0
            .run_mobile_plugin_async("openCustomTab", OpenCustomTabPayload { url, callback_url })
            .await
            .map_err(Into::into)
    }

    /// Opens a payment's payer page in the in-app browser: a Chrome Custom Tab on Android, a
    /// `SFSafariViewController` on iOS (NOT the authentication session: it is for sign-ins, asks
    /// the payer's consent to "sign in" and only ends on a redirect to our own scheme). Answers
    /// `handedOff` (Android) or `dismissed` (iOS, when the page goes away).
    pub async fn open_payment_page(&self, url: String) -> crate::Result<OpenCustomTabResponse> {
        self.0
            .run_mobile_plugin_async(
                "openPaymentPage",
                OpenCustomTabPayload {
                    url,
                    callback_url: None,
                },
            )
            .await
            .map_err(Into::into)
    }

    /// Closes the payer's page when the payment's own return reaches the app (iOS: the sheet stays
    /// over the app after the redirect; Android: the Custom Tab closes itself, nothing to do).
    pub async fn close_payment_page(&self) -> crate::Result<OpenCustomTabResponse> {
        self.0
            .run_mobile_plugin_async("closePaymentPage", ())
            .await
            .map_err(Into::into)
    }
}
