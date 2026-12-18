## P1 - The referent key gets its own keystore path, before the reporting scheme opens

target: 1.12.0

The referents' device secret (`vss_referent_<account>`, [vss-dossiers](../protocols/vss-dossiers.md#the-referents-space))
is stored today through the keystore path the messaging keys share. Before `VSS_ENABLED` is turned on
for real dossiers it gets a path of its own, built for it, in the keystore plugin
(`frontend/src-tauri/patches/tauri-plugin-keystore`) on both platforms. The read that tells "no key" from
"cannot read now" (`src-tauri/src/commands/vss.rs`, `read_key`) then takes its answer from that path.

Blocks: turning on `VSS_ENABLED` outside a demonstration. The details are in the private operations notes.
Closed by: the new path on Android and iOS, a referent space opened on both bench phones with it.
