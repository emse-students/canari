## P2 - the vendored `tauri-plugin-keystore` fork is behind upstream 2.1.0-alpha.2 (2026-11-11)

target: 1.9.1

Read by `vendored-upstream-report.sh` on 2026-11-11, from a working copy, against crates.io
([cicd](../cicd.md#a-vendored-fork-is-watched-for-upstream-releases-2026-10-21)): upstream published
`2.1.0-alpha.2`; the fork in `frontend/src-tauri/patches/tauri-plugin-keystore` is `2.1.0-alpha.1`,
with 1 `CANARI PATCH` hunk. It became visible when the fork joined the watch under the pre-release
rule. (The `wry` half of this entry closed on 2026-12-05: the fork was rebased onto 0.58.2 for
tauri 2.13, [mobile](../frontend/mobile.md#wry-main-pipe-patch).)

What upstream changed was not read here. Owed, in its own pull request:
1. Read upstream's changelog.
2. Take the published crate into `patches/tauri-plugin-keystore` and re-apply the hunk.
3. Move the `=` pin in `frontend/src-tauri/Cargo.toml`.
4. Let CI build the Android and iOS artefacts (the iOS notification extension reads the keystore).

The Monday `vendored-upstream` job stays red until it is done. Delete this entry then.
