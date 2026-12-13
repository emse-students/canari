//! The ONE Rust definition of which pages the plugin's in-app browser may open: https only, on an
//! exact host of a short list, per command. `customtabs:default` and the two payer permissions are
//! granted to the whole webview, so a script that got into it must not be able to open an arbitrary
//! page in a Canari-branded in-app browser. This is the gate in front of BOTH native platforms, and
//! the ONLY one for sign-in pages; Kotlin (`UrlGate.kt`) and Swift (`UrlGate.swift`) keep a copy of
//! the payer list only, and `inAppBrowserAllowlist.test.ts` fails when the sources drift.

use crate::Error;

/// The hosts of Lydia's payer page: production and homologation (the backend's two base URLs).
pub(crate) const LYDIA_PAYER_HOSTS: [&str; 2] = ["lydia-app.com", "homologation.lydia-app.com"];

/// The identity provider the app signs in through, embedded by `build.rs` from the SAME build-time
/// `VITE_AUTHENTIK_URL` the frontend reads (`authentikUrl()`): ONE source, never a second list. A
/// phone build without it does not compile; elsewhere it is empty and the sign-in gate refuses all.
/// The sign-in page and its end-session page both live on it.
const SIGN_IN_HOST: Option<&str> = option_env!("CANARI_SIGN_IN_HOST");

/// Why `url` is not `https://<one of hosts>/...`, or `None` when it is. No credentials, no port, no
/// control character, space or backslash: parsed by hand because lenient parsers read the host a
/// browser reaches differently.
fn refusal_of(url: &str, hosts: &[&str]) -> Option<&'static str> {
    let Some(rest) = url.strip_prefix("https://") else {
        return Some("not https");
    };
    if url
        .chars()
        .any(|c| c.is_control() || c == '\\' || c.is_whitespace())
    {
        return Some("control character, space or backslash");
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return Some("credentials in the address");
    }
    if authority.contains(':') {
        return Some("a port or an unusual host form");
    }
    if !hosts.contains(&authority.to_ascii_lowercase().as_str()) {
        return Some("host is not allowed");
    }
    None
}

fn check(what: &str, url: &str, hosts: &[&str]) -> Result<(), Error> {
    log::debug!("[customtabs] checking a {what} address");
    match refusal_of(url, hosts) {
        None => Ok(()),
        Some(why) => {
            // The URL itself is never logged: it names a payment request or carries an OIDC state.
            log::error!("[customtabs] ERROR refused a {what} page: {why}");
            Err(Error::UrlRefused(why))
        }
    }
}

/// Accepts a payer page address (typed refusal, logged at error).
pub(crate) fn check_payer_url(url: &str) -> Result<(), Error> {
    check("payer", url, &LYDIA_PAYER_HOSTS)
}

/// Accepts a sign-in or sign-out page address (typed refusal, logged at error). THIS is the only
/// sign-in gate: the Kotlin and Swift commands are reachable only through the Rust command, which
/// runs this first, so they hold no copy of the host.
pub(crate) fn check_sign_in_url(url: &str) -> Result<(), Error> {
    check_sign_in_url_for(url, SIGN_IN_HOST)
}

fn check_sign_in_url_for(url: &str, host: Option<&str>) -> Result<(), Error> {
    let hosts: Vec<&str> = host.into_iter().collect();
    check("sign-in", url, &hosts)
}

#[cfg(test)]
mod tests {
    use super::*;

    const REFUSED: [&str; 11] = [
        "https://evil.example/collect/payment/abc",
        "https://lydia-app.com.evil.example/x",
        "https://evil.example/lydia-app.com",
        "https://evil-lydia-app.com/x",
        "https://sub.lydia-app.com/x",
        "https://lydia-app.com@evil.example/x",
        "https://evil.example@lydia-app.com/x",
        "https://lydia-app.com:8443/x",
        "https://lydia-app.com\\@evil.example/x",
        "https://lydia-app.com /x",
        "http://lydia-app.com/collect/payment/abc",
    ];

    #[test]
    fn payer_accepts_the_two_lydia_hosts_over_https() {
        assert!(check_payer_url("https://lydia-app.com/collect/payment/abc/auto").is_ok());
        assert!(check_payer_url("https://homologation.lydia-app.com/collect/payment/abc").is_ok());
        assert!(check_payer_url("https://LYDIA-APP.com").is_ok());
    }

    #[test]
    fn payer_refuses_http_look_alikes_credentials_and_ports() {
        for url in REFUSED {
            assert!(check_payer_url(url).is_err(), "{url} must be refused");
        }
    }

    #[test]
    fn payer_refuses_other_schemes() {
        for url in [
            "intent://lydia-app.com/#Intent;end",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "",
            "lydia-app.com",
        ] {
            assert!(check_payer_url(url).is_err(), "{url} must be refused");
        }
    }

    const IDP: Option<&str> = Some("idp.example.test");

    fn sign_in(url: &str) -> Result<(), Error> {
        check_sign_in_url_for(url, IDP)
    }

    #[test]
    fn sign_in_accepts_the_configured_identity_provider_over_https() {
        assert!(sign_in("https://idp.example.test/application/o/authorize/?a=b").is_ok());
        assert!(sign_in("https://idp.example.test/if/flow/x/?next=%2Fy").is_ok());
        assert!(sign_in("https://IDP.example.test/application/o/canari/end-session/").is_ok());
    }

    #[test]
    fn sign_in_refuses_everything_when_no_provider_is_configured() {
        assert!(check_sign_in_url_for("https://idp.example.test/x", None).is_err());
    }

    #[test]
    fn sign_in_refuses_everything_else() {
        for url in [
            "http://miconnect.emse.fr/application/o/authorize/",
            "https://evil.example/application/o/authorize/",
            "https://miconnect.emse.fr.evil.example/x",
            "https://evil.example/miconnect.emse.fr",
            "https://miconnect.emse.fr@evil.example/x",
            "https://miconnect.emse.fr:8443/x",
            "https://auth.canari-emse.fr/x",
            // A payer page is not a sign-in page, and the reverse.
            "https://lydia-app.com/collect/payment/abc",
            "javascript:alert(1)",
            "",
        ] {
            assert!(sign_in(url).is_err(), "{url} must be refused");
        }
        assert!(check_payer_url("https://miconnect.emse.fr/x").is_err());
    }
}
