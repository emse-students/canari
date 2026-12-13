/**
 * MiConnect's (authentik's) base URL as this build is configured (`VITE_AUTHENTIK_URL`), without a
 * trailing slash. The ONE accessor: the auth store builds the sign-in URL from it and the in-app
 * browser's sign-in allowlist (`inAppBrowserAllowlist.ts`) takes its host from it, so the page the
 * app opens and the page it allows can never name two different hosts. The Rust side embeds the same
 * variable at compile time (`build.rs` of `tauri-plugin-customtabs`).
 */
export function authentikUrl(): string {
  return ((import.meta.env.VITE_AUTHENTIK_URL as string) || '').replace(/\/+$/, '');
}
