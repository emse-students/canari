/**
 * EVERY NATIVE COMMAND THE TAURI MLS PORT CALLS, AND WHAT EACH ONE OWES THE HAND-OFF.
 *
 * While the MLS state is handed to the background engines (`BaseMlsService.holdForHandOff`, from the
 * leave's export to the return's reload) this page must advance no ratchet and write no state: a
 * generation spent after the export is spent by the native drain too (`SecretReuseError` at the
 * peer), and the return's reload then reports `live-ahead` and erases the engines' advance.
 *
 * The port reaches Rust through ONE method, `TauriMlsService.native`, whose command name is typed by
 * this table: a command with no class here does not compile, and `nativeMlsCommands.test.ts` fails on
 * a raw `invoke` in the port, on a `#[tauri::command]` of `commands/mls.rs` that is neither listed
 * here nor declared unused, and on a listed command that Rust does not register. The class is what
 * `native` does about the hand-off, and it is decided HERE, once, so a new op cannot forget the gate.
 *
 * See docs/wiki/frontend/offline-and-weak-network.md (the hand-off gate) for the deadlock argument.
 */

/**
 * What a command owes the hand-off.
 *
 * - `read`: leaves the ratchet, the key store and `mls.bin` alone (epochs, membership, exports,
 *   queues the manager hands out). Runs at any time.
 * - `lifecycle`: starts, ends or re-keys the native session, or IS the resume reload that ends the
 *   hand-off. Never gated: the reload cannot wait for the hand-off it ends.
 * - `serialized`: advances the ratchet or the key store, and is ordered against the hand-off by the
 *   MLS mutex and the catch-up gate (a send, a decrypt, a commit, a join), or by a gate its caller
 *   takes BEFORE any hold (`checkpointWithChange`, `changeDeviceKey`, `createGroup`, `setAdmissionPolicy`: a
 *   counted gate the hold waits for). It is NOT parked here: a
 *   decrypt is called with a row owed (`RowsOwedLedger.owe`, nothing awaited between), so a wait there
 *   would hold the export's own wait. Reaching the call with the hand-off held is a leak, accused by
 *   name (`BaseMlsService.noteAdvanceWhileHandedOff`).
 * - `export`: writes `mls.bin` from the live manager. The first one after the hold IS the export (every
 *   op is parked from the hold on, so the state it writes is final); a later one is covered by it
 *   (`BaseMlsService.persistCheckpoint` skips it). A write that did not come through that path while the
 *   hand-off is held is a leak, accused by name.
 */
export type NativeCommandClass = 'read' | 'lifecycle' | 'serialized' | 'export';

/** The classification itself: every command of the port, by name. */
export const NATIVE_MLS_COMMANDS = {
  // ---- read ----
  obtenir_epoch: 'read',
  lister_groupes: 'read',
  lire_ledgers_mls: 'read',
  recenser_key_packages: 'read',
  last_resort_tenu: 'read',
  key_package_a_clef_privee: 'read',
  key_package_annonce_le_type_de_conversation: 'read',
  mls_state_absent: 'read',
  mls_state_owner: 'read',
  verifier_key_package: 'read',
  cles_signature_epinglees: 'read',
  epoques_departs: 'read',
  preuves_appartenance: 'read',
  prendre_evenements_appareils: 'read',
  prendre_constats_fork: 'read',
  date_feuille: 'read',
  cle_feuille: 'read',
  contexte_correspond_base: 'read',
  soumission_en_attente: 'read',
  welcomes_dus: 'read',
  groupes_commit_en_attente: 'read',
  exporter_ratchet_tree: 'read',
  exporter_group_info: 'read',
  mls_external_join_standing: 'read',
  mls_external_join_tree_identities: 'read',
  exporter_secret: 'read',
  exporter_secret_at_epoch: 'read',
  groupe_actif: 'read',
  lister_identites_membres: 'read',
  lire_type_de_conversation: 'read',
  graine_member_signature_key: 'read',
  feuille_portant_cle: 'read',
  graine_run: 'read',
  graine_sign_with_device_credential: 'read',
  recuperer_cle_session_mls: 'read',
  load_push_context: 'read',
  // ---- lifecycle ----
  initialiser_mls: 'lifecycle',
  recharger_mls_au_resume: 'lifecycle',
  actualiser_cle_keystore_avec_devicekey: 'lifecycle',
  supprimer_cle_appareil: 'lifecycle',
  store_device_identity: 'lifecycle',
  store_push_context: 'lifecycle',
  // ---- serialized ----
  creer_groupe: 'serialized',
  definir_politique_admission: 'serialized',
  skip_send_generations: 'serialized',
  ajouter_membres_bulk: 'serialized',
  remplacer_appareil: 'serialized',
  retirer_membres: 'serialized',
  retirer_membres_par_appareil: 'serialized',
  rafraichir_feuille: 'serialized',
  confirmer_commit_welcome_du: 'serialized',
  welcome_remis: 'serialized',
  confirmer_commit: 'serialized',
  annuler_commit: 'serialized',
  rejoindre_par_commit_externe: 'serialized',
  trailer_welcome: 'serialized',
  envoyer_message_bytes: 'serialized',
  recevoir_message_bytes: 'serialized',
  liberer_type_de_conversation: 'serialized',
  recevoir_messages_batch: 'serialized',
  generer_key_packages_et_persister: 'serialized',
  oublier_key_packages: 'serialized',
  oublier_groupe: 'serialized',
  // ---- export ----
  sauvegarder_mls_et_persister: 'export',
} as const satisfies Record<string, NativeCommandClass>;

/**
 * THE COMMANDS THAT CHANGE WHAT `mls.bin` MUST HOLD BUT ARE NOT A RATCHET ADVANCE: a group created, a
 * member or a device changed, a commit staged or settled, a join, a Welcome, a policy, a forget. The
 * door marks the session persister DIRTY when one of them settles (`TauriMlsService.native`), so the
 * leave's export - which writes nothing for a clean persister - cannot skip a structural change the
 * live manager holds and the file does not (a distribution group created just before the leave, its
 * base already public, was lost that way). By construction, not per call site: a command of a gated
 * class that is in neither list fails `nativeMlsCommands.test.ts`.
 */
export const NATIVE_MLS_STRUCTURAL_COMMANDS = [
  'creer_groupe',
  'liberer_type_de_conversation',
  'definir_politique_admission',
  'ajouter_membres_bulk',
  'remplacer_appareil',
  'retirer_membres',
  'retirer_membres_par_appareil',
  'rafraichir_feuille',
  'confirmer_commit_welcome_du',
  'welcome_remis',
  'confirmer_commit',
  'annuler_commit',
  'rejoindre_par_commit_externe',
  'trailer_welcome',
  'oublier_groupe',
] as const satisfies readonly NativeMlsCommand[];

/**
 * The gated commands that are NOT structural: a ratchet advance (the native unsaved-ratchet flag and the
 * pipeline's own checkpoints cover it) or a write that checkpoints itself.
 */
export const NATIVE_MLS_NOT_STRUCTURAL_COMMANDS = [
  'skip_send_generations',
  'envoyer_message_bytes',
  'recevoir_message_bytes',
  'recevoir_messages_batch',
  'generer_key_packages_et_persister',
  'oublier_key_packages',
] as const satisfies readonly NativeMlsCommand[];

/** True when `command` is structural ({@link NATIVE_MLS_STRUCTURAL_COMMANDS}). */
export function isStructuralNativeCommand(command: NativeMlsCommand): boolean {
  return (NATIVE_MLS_STRUCTURAL_COMMANDS as readonly string[]).includes(command);
}

/** A command of the port: the type `TauriMlsService.native` takes, so an unclassified one cannot compile. */
export type NativeMlsCommand = keyof typeof NATIVE_MLS_COMMANDS;

/**
 * The `#[tauri::command]` functions of `commands/mls.rs` the port never calls, so the test that
 * reads the Rust file can tell "unused on purpose" from "added and not classified". Calling one
 * means moving it to {@link NATIVE_MLS_COMMANDS} with a class.
 */
export const NATIVE_MLS_COMMANDS_NOT_USED_BY_THE_PORT = [
  // The TS side of these is another module (the Graine and history engines), not this port.
  'graine_session_keypair',
  'graine_sign_with_session_key',
  'graine_verify_signature',
  'graine_verify_signatures',
  'history_answer_keypair',
  'seal_history_answer',
  'open_history_answer',
  // Ends the native session at a sign-out (`mlsStateOwner`/session teardown), not the port.
  'terminer_session_mls',
] as const;

/** The class of `command`. */
export function nativeCommandClass(command: NativeMlsCommand): NativeCommandClass {
  return NATIVE_MLS_COMMANDS[command];
}
