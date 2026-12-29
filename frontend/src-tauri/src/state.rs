//! Shared application state and utility types for the Tauri backend.

use mls_core::MlsManager;
use std::sync::{Arc, Mutex};

/// Application state managed by Tauri, injected into every command.
pub(crate) struct AppState {
    pub mls_manager: Arc<Mutex<Option<MlsManager>>>,
    /// At-rest key of the live MLS session, resolved once by `initialiser_mls`.
    ///
    /// Biometric sessions keep the key in the platform keystore and never hand it to the JS
    /// layer, so every later `sauvegarder_*` / `generer_key_packages_*` call arrives with an
    /// empty `device_key_b64`. Caching the resolved key here is what lets those saves succeed
    /// without firing one BiometricPrompt per save.
    pub device_key: Arc<Mutex<Option<[u8; 32]>>>,
}

/// A slow statement (one past this) is still reported, at WARN; every other statement is silent.
const SLOW_STATEMENT_THRESHOLD: std::time::Duration = std::time::Duration::from_secs(1);

/// The connect options of every native SQLite pool the app opens itself, with sqlx's per-statement
/// logging off.
///
/// sqlx 0.9 logs EVERY statement at debug under `sqlx::query` (about 112 lines per cold start on a
/// phone, 1.9.0-alpha.5): the lines name nothing a reader could act on, and the code's own logs
/// already say what the statement was for. A statement slower than [`SLOW_STATEMENT_THRESHOLD`]
/// still warns. The pool `tauri-plugin-sql` opens for the web side takes no such option, so that one
/// is capped by the logger (`process_logger::QUIET_STATEMENT_TARGET`).
pub(crate) fn sqlite_options(path: &std::path::Path) -> sqlx::sqlite::SqliteConnectOptions {
    use sqlx::ConnectOptions;
    log::debug!("[SQLITE] connect options built, statement logging off");
    sqlx::sqlite::SqliteConnectOptions::new()
        .filename(path)
        .log_statements(log::LevelFilter::Off)
        .log_slow_statements(log::LevelFilter::Warn, SLOW_STATEMENT_THRESHOLD)
}

/// The code every MLS command answers when no manager is installed - never initialised in this
/// process, or ended by [`crate::concurrency::end_native_session`] (a sign-out, an account switch, a
/// failed `initialiser_mls`, a state sweep).
///
/// **IT IS THE CONTRACT THAT CROSSES THE TAURI BOUNDARY, NOT THE SENTENCE AFTER IT.** Unlike the
/// `STATE_*` and `KEYSTORE_KEY_UNAVAILABLE` codes (typed `{ code, message }` since step 1), this one is
/// still a string on the bridge, read by the TypeScript side (`isMlsManagerAbsent`) as a leading
/// token and never the prose. It moves in the separately reviewed step 2, with the other string
/// prefixes; until then the boundary has two conventions, on purpose. A command waiting on the manager mutex while a
/// teardown holds it receives this once the teardown releases it - it never acts on the previous
/// account's manager and never waits for a new one.
pub(crate) const MLS_MANAGER_ABSENT: &str = "MLS_MANAGER_ABSENT";

/// The leading code of a resume reload whose `mls.bin` THIS SESSION'S KEY CANNOT OPEN: the key does
/// not decode, or the file does not decrypt or parse under it. Retrying cannot change that, so the
/// WebView reopens the session at the PIN gate (`isMlsReloadUnreadable`, `TauriMlsService`); every
/// other reload failure (a lock, a read) may pass and is retried. Same convention as
/// [`MLS_MANAGER_ABSENT`]: the token is the contract, never the sentence after it.
pub(crate) const MLS_RELOAD_UNREADABLE: &str = "MLS_RELOAD_UNREADABLE";

/// The leading code of a key-package mint or forget whose CHECKPOINT failed at its export, seal or
/// write (`CheckpointFailure::NotWritten`): the state holding the change could not be written, and
/// the change was taken back. The app reads it as `KeyPackageRoundNotWrittenError`
/// (`isMlsStateNotWritten`); every other refusal of those commands (no manager, no key, a mint that
/// failed) keeps its own string. Same convention as [`MLS_MANAGER_ABSENT`].
pub(crate) const MLS_STATE_NOT_WRITTEN: &str = "MLS_STATE_NOT_WRITTEN";

/// The leading code of a checkpoint REFUSED by the write's compare-and-swap: `mls.bin` was replaced by
/// another writer since this process's live manager last read or wrote it, so nothing was written and
/// the change (a mint's bundles) was taken back. The app reads it as `MlsStateStaleError`
/// (`isMlsStateStale`) and answers by RE-READING the file, never by sending the same write again.
/// Same convention as [`MLS_MANAGER_ABSENT`].
pub(crate) const MLS_STATE_STALE: &str = "MLS_STATE_STALE";

/// The error string of a [`MLS_STATE_NOT_WRITTEN`] failure, a [`MLS_STATE_STALE`] one, and the plain
/// one of every other.
pub(crate) fn checkpoint_failure_error(failure: crate::concurrency::CheckpointFailure) -> String {
    match failure {
        crate::concurrency::CheckpointFailure::Stale(stale) => stale.to_error_string(),
        crate::concurrency::CheckpointFailure::NotWritten(e) => {
            format!("{MLS_STATE_NOT_WRITTEN}: {e}")
        }
        crate::concurrency::CheckpointFailure::BeforeExport(e) => e,
    }
}

/// The error string of [`MLS_MANAGER_ABSENT`], built in one place so every command says it the same way.
pub(crate) fn manager_absent_error() -> String {
    format!("{MLS_MANAGER_ABSENT}: no MLS session is installed in this process")
}

/// The installed manager, or the [`MLS_MANAGER_ABSENT`] refusal. Read access.
pub(crate) fn live_manager(slot: &Option<MlsManager>) -> Result<&MlsManager, String> {
    slot.as_ref().ok_or_else(manager_absent_error)
}

/// The installed manager, or the [`MLS_MANAGER_ABSENT`] refusal. Write access.
pub(crate) fn live_manager_mut(slot: &mut Option<MlsManager>) -> Result<&mut MlsManager, String> {
    slot.as_mut().ok_or_else(manager_absent_error)
}

/// SQLite pool dedicated to queued MLS messages (Sender Ratchet gap).
/// Separate from tauri-plugin-sql (JS side) so it stays reachable from Rust commands.
pub(crate) struct PendingDb(pub Arc<sqlx::SqlitePool>);

/// Adds `column` to `pending_mls_messages` with `alter` when the table does not have it yet - the
/// upgrade of a database created before that column existed.
///
/// THE SCHEMA IS READ FIRST, NOT LEARNT FROM A FAILING ALTER. Until 2026-12-06 the ALTER ran on
/// every start and its result was dropped (`let _ =`), so the expected "duplicate column" and a
/// real failure (locked file, full disk) looked the same: silent. SQLite reports both as the
/// generic `SQLITE_ERROR`, so no error code separates them; `pragma_table_info` states the fact
/// instead, and the ALTER now runs only when it is owed, so any failure it returns is a real one.
/// Logged rather than propagated: a start that could not add the column was not fatal before
/// either, and the queries that need it fail loudly on their own.
pub(crate) async fn add_pending_column_if_missing(
    pool: &sqlx::SqlitePool,
    column: &'static str,
    alter: &'static str,
) {
    log::debug!("add_pending_column_if_missing: {column}"); // log-safe: a compile-time column name
    let present: Result<Option<i64>, sqlx::Error> = sqlx::query_scalar(
        "SELECT 1 FROM pragma_table_info('pending_mls_messages') WHERE name = ?",
    )
    .bind(column)
    .fetch_optional(pool)
    .await;
    match present {
        Ok(Some(_)) => log::debug!("pending DB: column {column} already present"), // log-safe: a compile-time column name
        Ok(None) => match sqlx::query(alter).execute(pool).await {
            Ok(_) => log::info!("pending DB: added column {column}"), // log-safe: a compile-time column name
            Err(e) => log::error!("pending DB: adding column {column} failed: {e}"), // log-safe: a compile-time column name
        },
        Err(e) => log::error!("pending DB: reading the columns before adding {column} failed: {e}"), // log-safe: a compile-time column name
    }
}

/// Result of a batch KeyPackage generation: the two things the caller publishes, and nothing else.
///
/// IT CARRIED THE WHOLE ENCRYPTED STATE UNTIL 2026-09-16, AND NOTHING EVER READ IT. The command
/// writes the blob itself (`write_mls_state_blob`), so the copy handed back was pure transport:
/// Tauri serialises a `Vec<u8>` as a JSON array of integers, several bytes of wire per byte of
/// state, on every connection. A lived-in profile's state is 7.5 MB and the worst phone measured
/// in the 2026-09 campaign reached 19 548 753 B.
#[derive(serde::Serialize)]
pub(crate) struct KeyPackageBatchResult {
    pub fallback: DatedKeyPackagePayload,
    pub pool_packages: Vec<DatedKeyPackagePayload>,
}

/// A key package and the instant it stops being usable, on its way to the delivery service.
///
/// The expiry crosses this boundary because nothing on the far side can recover it: the server
/// stores an opaque base64 string, the frontend cannot parse an MLS KeyPackage, and a row's age is
/// not evidence for it - the last-resort package is REPUBLISHED unchanged while its row's
/// `createdAt` is reset on every re-registration. See `mls_core::DatedKeyPackage`, which carries
/// the production measurement this was written for.
///
/// `not_after_secs` is seconds since the UNIX epoch, `f64` rather than `u64` because Tauri hands a
/// `u64` to JS as a JSON number anyway and the narrower type says so honestly.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DatedKeyPackagePayload {
    pub public: Vec<u8>,
    pub not_after_secs: f64,
}

impl From<mls_core::DatedKeyPackage> for DatedKeyPackagePayload {
    fn from(d: mls_core::DatedKeyPackage) -> Self {
        Self {
            public: d.public,
            not_after_secs: d.not_after as f64,
        }
    }
}

/// An authored frame as `envoyer_message_bytes` hands it to TypeScript:
/// `{ ciphertext: number[], authorProof: number[] }` (`mls_core::authorship`), inside the
/// `sealed` outcome of `Scellement`.
#[derive(Debug, PartialEq, serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuthoredFramePayload {
    pub ciphertext: Vec<u8>,
    pub author_proof: Vec<u8>,
}

impl From<mls_core::authorship::AuthoredFrame> for AuthoredFramePayload {
    fn from(f: mls_core::authorship::AuthoredFrame) -> Self {
        Self {
            ciphertext: f.ciphertext,
            author_proof: f.author_proof,
        }
    }
}

/// One fork finding as `prendre_constats_fork` hands it to TypeScript
/// (`{ kind, groupId, epoch, peer, detail }`, `mls_core::fork_check`).
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ForkFindingPayload {
    pub kind: &'static str,
    pub group_id: String,
    pub epoch: f64,
    pub peer: String,
    pub detail: String,
}

impl From<mls_core::fork_check::ForkFinding> for ForkFindingPayload {
    fn from(f: mls_core::fork_check::ForkFinding) -> Self {
        Self {
            kind: f.kind.code(),
            group_id: f.group_id,
            epoch: f.epoch as f64,
            peer: f.peer,
            detail: f.detail,
        }
    }
}

/// One decrypted application message as the foreground decrypt hands it to TypeScript:
/// `{ data: number[], sender: string | null, author: 'unsigned' | 'verified' | 'refused' }`.
/// `sender` is the identity OpenMLS verified the frame against (`userId:deviceId`), the one sender
/// a client may believe (channel-encryption section 21); `author` is the author-proof verdict, and
/// a proof stays at the end of `data` only when it is `verified`.
#[derive(serde::Serialize, Clone)]
pub(crate) struct DecryptedFrame {
    pub data: Vec<u8>,
    pub sender: Option<String>,
    pub author: &'static str,
}

impl From<mls_core::IncomingApplication> for DecryptedFrame {
    fn from(app: mls_core::IncomingApplication) -> Self {
        Self {
            data: app.plaintext,
            sender: app.sender_identity,
            author: app.author.code(),
        }
    }
}

/// Per-message outcome for batch MLS decrypt (history catch-up).
#[derive(serde::Serialize, Clone)]
pub(crate) struct BatchDecryptItem {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Vec<u8>>,
    /// The sender OpenMLS verified the frame against (`userId:deviceId`), beside `data` and
    /// only with it - the one sender a client may believe (channel-encryption section 21).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender: Option<String>,
    /// The author-proof verdict (`unsigned`, `verified`, `refused`), beside `data` and only with it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Maps a single decrypt outcome to a `BatchDecryptItem`.
pub(crate) fn map_decrypt_outcome(
    result: Result<Option<mls_core::IncomingApplication>, mls_core::MlsError>,
) -> BatchDecryptItem {
    match result {
        Ok(Some(app)) => BatchDecryptItem {
            ok: true,
            data: Some(app.plaintext),
            sender: app.sender_identity,
            author: Some(app.author.code()),
            error: None,
        },
        Ok(None) => BatchDecryptItem {
            ok: true,
            data: None,
            sender: None,
            author: None,
            error: None,
        },
        // Every error is REPORTED, `SecretReuse` included. It used to be mapped to
        // `ok: true, data: None` here, on the argument that a consumed generation during a history
        // REPLAY is expected - which is true, and was still the wrong place to decide it. "This
        // generation is consumed" and "I already have this message" are different facts, and the
        // only evidence that separates them is the frame's own bytes against the seen-frame ledger,
        // which lives in `history.ts` and not here. A layer that cannot make a distinction must not
        // make it: this one answered the question anyway and threw the answer away, which is what
        // let a rewound sender's loss pass for a duplicate for months (WP-PENDING-2). The caller
        // still ACKs; only the diagnosis reaches it now. Mirrored in `mls-wasm`'s batch. [[S5]]
        Err(e) => BatchDecryptItem {
            ok: false,
            data: None,
            sender: None,
            author: None,
            error: Some(e.to_string()),
        },
    }
}

/// Decrypts an ordered page of ciphertexts under one manager lock (S5 native path).
pub(crate) fn decrypt_messages_batch(
    manager: &mut MlsManager,
    group_id: &str,
    messages: &[Vec<u8>],
) -> Vec<BatchDecryptItem> {
    let refs: Vec<&[u8]> = messages.iter().map(|m| m.as_slice()).collect();
    manager
        .process_incoming_messages(group_id, &refs)
        .into_iter()
        .map(map_decrypt_outcome)
        .collect()
}

#[cfg(test)]
mod pending_column_tests {
    use super::add_pending_column_if_missing;

    const ALTER: &str =
        "ALTER TABLE pending_mls_messages ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0";

    async fn columns(pool: &sqlx::SqlitePool) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT name FROM pragma_table_info('pending_mls_messages') ORDER BY cid",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    /// A table created before the column gets it once; a second start finds it present and runs
    /// no ALTER (which would fail with "duplicate column" and leave the table as it is).
    #[test]
    fn the_column_is_added_once_and_a_second_start_leaves_it() {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .max_connections(1)
                .connect("sqlite::memory:")
                .await
                .unwrap();
            sqlx::query("CREATE TABLE pending_mls_messages (id TEXT PRIMARY KEY)")
                .execute(&pool)
                .await
                .unwrap();

            add_pending_column_if_missing(&pool, "attempt_count", ALTER).await;
            assert_eq!(columns(&pool).await, vec!["id", "attempt_count"]);

            add_pending_column_if_missing(&pool, "attempt_count", ALTER).await;
            assert_eq!(columns(&pool).await, vec!["id", "attempt_count"]);
        });
    }

    /// The options silence statements (the cold-start noise of 1.9.0-alpha.5) and keep slow ones.
    #[test]
    fn the_native_pools_do_not_log_each_statement() {
        let options = super::sqlite_options(std::path::Path::new("x.db"));
        let shown = format!("{options:?}");
        assert!(shown.contains(" statements_level: Off"), "{shown}");
        assert!(shown.contains("slow_statements_level: Warn"), "{shown}");
    }
}
