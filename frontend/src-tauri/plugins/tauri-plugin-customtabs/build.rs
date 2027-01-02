// Every command reachable from JS must be listed here: the ACL is generated from this list, and a
// command missing from it is rejected at the IPC boundary at runtime with no compile-time hint.
const COMMANDS: &[&str] = &[
    "open_custom_tab",
    "open_payment_page",
    "close_payment_page",
    "sign_in_link_state",
];

/// The build-time name of the identity provider's origin, the ONE the frontend reads too
/// (`authentikUrl()` in `auth.ts`): the process environment first, then the `.env` the release
/// workflows write for the frontend build.
const IDP_VAR: &str = "VITE_AUTHENTIK_URL";

/// The value of [`IDP_VAR`], from the environment or `frontend/.env`.
fn configured_idp_url() -> Option<String> {
    if let Ok(v) = std::env::var(IDP_VAR) {
        if !v.trim().is_empty() {
            return Some(v.trim().to_string());
        }
    }
    let dir = std::env::var("CARGO_MANIFEST_DIR").ok()?;
    let env_file = std::path::Path::new(&dir).join("../../../.env");
    println!("cargo:rerun-if-changed={}", env_file.display());
    let text = std::fs::read_to_string(env_file).ok()?;
    text.lines()
        .filter_map(|l| l.trim().strip_prefix("VITE_AUTHENTIK_URL="))
        .map(|v| v.trim().trim_matches(|c| c == '"' || c == '\'').to_string())
        .find(|v| !v.is_empty())
}

/// The host of an https origin with no credentials and no port (the same shape the runtime gate
/// accepts), lowercased.
fn https_host(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty()
        || authority.contains(['@', ':', '\\'])
        || authority
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    Some(authority.to_ascii_lowercase())
}

fn main() {
    println!("cargo:rerun-if-env-changed={IDP_VAR}");
    let mobile = matches!(
        std::env::var("CARGO_CFG_TARGET_OS").as_deref(),
        Ok("android") | Ok("ios")
    );
    match configured_idp_url().as_deref().and_then(https_host) {
        Some(host) => println!("cargo:rustc-env=CANARI_SIGN_IN_HOST={host}"),
        // A phone build with no identity provider would ship an EMPTY sign-in allowlist: sign-in
        // refused on every device. Fail here, where the misconfiguration is, not on a phone.
        None if mobile => panic!(
            "{IDP_VAR} is missing or is not an https origin with no port (set it in the environment \
             or in frontend/.env): the sign-in tab's allowlist is derived from it"
        ),
        // Desktop and host tests never open the sign-in tab: the gate refuses everything there.
        None => {}
    }
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
