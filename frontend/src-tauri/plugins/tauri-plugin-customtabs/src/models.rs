use serde::{Deserialize, Serialize};

/// How the in-app browser surface `open_custom_tab` presented came to an end, as the NATIVE side
/// knows it - the page decides what to do with its busy sign-in button from this, never from a
/// clock.
///
/// - `Completed` (iOS): the session intercepted the `fr.emse.canari://` redirect and re-opened it
///   through the app's own scheme - answered only once that re-dispatch succeeded - so the shared
///   deep-link pipeline (`/auth/callback`) takes over.
/// - `Cancelled` (iOS): the user closed the sheet (its close button, "Annuler" on the consent
///   alert) - nothing comes back, and the page must hand its button back.
/// - `HandedOff` (Android): the Chrome Custom Tab is a separate activity the OS owns; the plugin
///   cannot see it end, and its end IS the app's foreground edge, which the page already observes.
/// - `Dismissed` (iOS, `open_payment_page` / `close_payment_page` only): the payer's page (a
///   `SFSafariViewController`) is gone - the payer tapped "Done", or the app's own payment return
///   closed it. The page reads the payment's state from this, since a sheet that goes away raises no
///   foreground edge.
///
/// A session that failed for any other reason is not an outcome: the command REJECTS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CustomTabOutcome {
    Completed,
    Cancelled,
    HandedOff,
    Dismissed,
}

/// What `open_custom_tab` answers: `{ "outcome": "completed" | "cancelled" | "handedOff" }`, plus
/// `callbackUrl` when an iOS session asked for an `https` return completed.
/// Deserialising it here is the type boundary - an outcome the native side invents and this enum
/// does not name fails the command instead of reaching the page as a string nobody handles.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenCustomTabResponse {
    pub outcome: CustomTabOutcome,
    /// The address an `https` return came back on. It carries the authorization code: never logged.
    #[serde(
        default,
        rename = "callbackUrl",
        skip_serializing_if = "Option::is_none"
    )]
    pub callback_url: Option<String>,
}

/// Whether the system verified a host as an App Link of this install (`signInLinkState`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HostVerification {
    Verified,
    Unverified,
    Unknown,
}

/// What `sign_in_link_state` answers: the verdict and why, for the page's log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SignInLinkState {
    pub state: HostVerification,
    pub reason: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_outcome_round_trips_under_its_wire_name() {
        for (outcome, wire) in [
            (CustomTabOutcome::Completed, "completed"),
            (CustomTabOutcome::Cancelled, "cancelled"),
            (CustomTabOutcome::HandedOff, "handedOff"),
            (CustomTabOutcome::Dismissed, "dismissed"),
        ] {
            let json = format!(r#"{{"outcome":"{wire}"}}"#);
            let parsed: OpenCustomTabResponse = serde_json::from_str(&json).unwrap();
            assert_eq!(parsed.outcome, outcome);
            assert_eq!(serde_json::to_string(&parsed).unwrap(), json);
        }
    }

    #[test]
    fn the_https_callback_address_crosses_the_boundary() {
        let json = r#"{"outcome":"completed","callbackUrl":"https://x.example/cb?code=1"}"#;
        let parsed: OpenCustomTabResponse = serde_json::from_str(json).unwrap();
        assert_eq!(
            parsed.callback_url.as_deref(),
            Some("https://x.example/cb?code=1")
        );
        assert_eq!(serde_json::to_string(&parsed).unwrap(), json);
    }

    #[test]
    fn the_link_state_reads_the_kotlin_shape_and_refuses_an_unknown_state() {
        for (state, wire) in [
            (HostVerification::Verified, "verified"),
            (HostVerification::Unverified, "unverified"),
            (HostVerification::Unknown, "unknown"),
        ] {
            let json = format!(r#"{{"state":"{wire}","reason":"r"}}"#);
            let parsed: SignInLinkState = serde_json::from_str(&json).unwrap();
            assert_eq!(parsed.state, state);
        }
        assert!(
            serde_json::from_str::<SignInLinkState>(r#"{"state":"selected","reason":"r"}"#).is_err()
        );
    }

    #[test]
    fn an_unknown_outcome_is_refused() {
        assert!(
            serde_json::from_str::<OpenCustomTabResponse>(r#"{"outcome":"presented"}"#).is_err()
        );
    }
}
