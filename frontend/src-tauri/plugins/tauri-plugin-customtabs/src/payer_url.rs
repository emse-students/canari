//! The ONE Rust definition of which pages the in-app payer browser may open (https only, on a
//! Lydia host). `customtabs:allow-open-payment-page` is granted to the whole webview, so this is
//! the gate in front of BOTH native platforms; Kotlin and Swift keep their own copy of the same
//! list as defence in depth, and `paymentPageAllowlist.test.ts` fails when the sources drift.

use crate::Error;

/// The hosts of Lydia's payer page: production and homologation (the backend's two base URLs).
pub(crate) const LYDIA_PAYER_HOSTS: [&str; 2] = ["lydia-app.com", "homologation.lydia-app.com"];

/// Accepts `url` only when it is `https://<a Lydia payer host>/...` with no credentials, no port and
/// no control character or backslash. Refusal is typed ([`Error::PaymentUrlRefused`]) and logged at
/// error: the URL itself is never logged, it names a payment request.
pub(crate) fn check_payer_url(url: &str) -> Result<(), Error> {
    log::debug!("[customtabs] checking a payer page address");
    let refused = |why: &'static str| {
        log::error!("[customtabs] ERROR refused a payer page: {why}");
        Err(Error::PaymentUrlRefused(why))
    };
    let Some(rest) = url.strip_prefix("https://") else {
        return refused("not https");
    };
    if url.chars().any(|c| c.is_control() || c == '\\' || c.is_whitespace()) {
        return refused("control character, space or backslash");
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return refused("credentials in the address");
    }
    if authority.contains(':') {
        return refused("a port or an unusual host form");
    }
    if !LYDIA_PAYER_HOSTS.contains(&authority.to_ascii_lowercase().as_str()) {
        return refused("host is not a Lydia payer host");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_two_lydia_hosts_over_https() {
        assert!(check_payer_url("https://lydia-app.com/collect/payment/abc/auto").is_ok());
        assert!(check_payer_url("https://homologation.lydia-app.com/collect/payment/abc").is_ok());
        assert!(check_payer_url("https://LYDIA-APP.com").is_ok());
    }

    #[test]
    fn refuses_http_even_on_a_lydia_host() {
        assert!(check_payer_url("http://lydia-app.com/collect/payment/abc").is_err());
    }

    #[test]
    fn refuses_other_hosts_and_look_alikes() {
        for url in [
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
        ] {
            assert!(check_payer_url(url).is_err(), "{url} must be refused");
        }
    }

    #[test]
    fn refuses_other_schemes() {
        for url in ["intent://lydia-app.com/#Intent;end", "javascript:alert(1)", "file:///etc/passwd", "", "lydia-app.com"] {
            assert!(check_payer_url(url).is_err(), "{url} must be refused");
        }
    }
}
