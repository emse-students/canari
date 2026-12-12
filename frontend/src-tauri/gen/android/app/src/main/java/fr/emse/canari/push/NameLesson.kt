package fr.emse.canari.push

/**
 * WHEN A DECRYPTED PUSH TEACHES THE DEVICE'S NAMES COPY (sealed names, 2026-12-12).
 *
 * `group_names.json` titles every dead-app banner, and the WebView alone cannot keep it current: a
 * group named or renamed while the app is closed is only ever seen by the push decrypt. That decrypt
 * hands Rust the frame's `nameStatement` and Rust applies the app's own order
 * (`commands/group_names.rs`, `learn_group_name`). THIS is the one decision shared by the two places
 * that hand it over - a visible banner (`groupRenamed`, titled in the same call) and a SILENT frame
 * (`groupNamed`, which draws nothing and used to be dropped before its statement was read, so a
 * group created while the app was closed had no copy and its first banner was titled by its
 * members, the sender among them).
 *
 * Never for a push the server DECLARED a DM (`isGroup == false`): a DM peer holds the same MLS keys
 * and can send a rename frame, and a DM's title is its peer's. Undeclared (`null`) is a server
 * fault, rare, and Rust refuses a declared DM itself too.
 *
 * Compiled by the JVM test project too, so nothing here may import Android.
 */
object NameLesson {
    /** The statement to teach, or null when none is owed: no statement, or a declared DM. */
    fun owed(statementJson: String?, declaredGroup: Boolean?): String? =
        if (declaredGroup == false) null else statementJson?.takeIf { it.isNotEmpty() }
}
