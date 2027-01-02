use tauri::{command, AppHandle, Runtime};

#[cfg(mobile)]
use crate::CustomTabsExt;
use crate::{OpenCustomTabResponse, SignInLinkState};

/// Presents `url` in the platform's in-app browser surface and answers once the native side knows
/// how it ended (see [`crate::CustomTabOutcome`]) - on iOS that is when the sheet goes away, which
/// can be minutes after the call.
#[command]
pub(crate) async fn open_custom_tab<R: Runtime>(
    app: AppHandle<R>,
    url: String,
    callback_url: Option<String>,
) -> crate::Result<OpenCustomTabResponse> {
    // The webview may be asked by an injected script: only the identity provider's https pages
    // open here, whatever the platform (this is the only check: native has no copy).
    crate::url_gate::check_sign_in_url(&url)?;
    #[cfg(mobile)]
    {
        app.custom_tabs().open_custom_tab(url, callback_url).await
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, url, callback_url);
        Err(crate::Error::Unsupported)
    }
}

/// Presents a payment's payer page in the in-app browser (a Custom Tab, a `SFSafariViewController`)
/// and answers once the native side knows how it ended: `dismissed` on iOS when the page goes away,
/// `handedOff` on Android.
#[command]
pub(crate) async fn open_payment_page<R: Runtime>(
    app: AppHandle<R>,
    url: String,
) -> crate::Result<OpenCustomTabResponse> {
    // The webview may be asked by an injected script: only a Lydia https page opens, whatever the
    // platform (Kotlin and Swift check again).
    crate::url_gate::check_payer_url(&url)?;
    #[cfg(mobile)]
    {
        app.custom_tabs().open_payment_page(url).await
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, url);
        Err(crate::Error::Unsupported)
    }
}

/// Closes the payer's page when the payment's own return reaches the app.
#[command]
pub(crate) async fn close_payment_page<R: Runtime>(
    app: AppHandle<R>,
) -> crate::Result<OpenCustomTabResponse> {
    #[cfg(mobile)]
    {
        app.custom_tabs().close_payment_page().await
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}

/// Whether the system verified `host` as an App Link of this install. Android only is asked: the
/// page does not call it elsewhere. Reads the app's own state, so any host may be named.
#[command]
pub(crate) async fn sign_in_link_state<R: Runtime>(
    app: AppHandle<R>,
    host: String,
) -> crate::Result<SignInLinkState> {
    #[cfg(mobile)]
    {
        app.custom_tabs().sign_in_link_state(host).await
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, host);
        Err(crate::Error::Unsupported)
    }
}
