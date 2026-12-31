use log::{Level, Metadata, Record};
use mls_core::pending_submission::PendingSubmissionRead;
use mls_core::{MlsManager, StateLoadRefusal};
use wasm_bindgen::prelude::*;

mod pin_crypto;
pub use pin_crypto::*;

mod vss;
pub use vss::*;

// --- Custom Logger that calls JS function `window.wasm_bindings_log(level, msg)` ---

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = window, js_name = wasm_bindings_log)]
    fn js_log(level: &str, s: &str);
}

struct WebLogger;

impl log::Log for WebLogger {
    fn enabled(&self, metadata: &Metadata) -> bool {
        metadata.level() <= Level::Info
    }

    fn log(&self, record: &Record) {
        if self.enabled(record.metadata()) {
            let message = format!("{}", record.args());
            // WHO WROTE THE LINE DECIDES ITS SEVERITY, AND ONLY THIS SIDE CAN SEE THAT. `target()`
            // is the emitting module path; it does not cross into JS, where only the formatted
            // level and text arrive. So the decision is made here, once, by `mls_core::logging`
            // (which carries the reasoning and the tests) - and `wasm_bindings_log` on the other
            // side prints what Rust decided instead of keeping a second, drifting copy of it.
            let level = mls_core::logging::console_level(record.level(), record.target());
            js_log(&level.to_string(), &message);
        }
    }

    fn flush(&self) {}
}

/// A key package about to be published, and the instant it stops being usable.
///
/// The JS side cannot parse an MLS KeyPackage and neither can the delivery service, so the expiry
/// has to cross this boundary explicitly or it is lost - see `mls_core::DatedKeyPackage`, which
/// carries the reasoning and the production measurement that made it necessary.
///
/// **`f64` SECONDS AND NOT A `u64`, DELIBERATELY.** wasm-bindgen marshals a Rust `u64` as a JS
/// `BigInt`, and this crate has already paid for that once: `existing_last_resort_key_package` was
/// declared to JS as taking a `number`, `ToBigInt` throws a `TypeError` on any Number, and for a
/// whole release no web client published a single key package. A `BigInt` returned here would put
/// the same trap on the way out - `JSON.stringify` refuses one outright. Seconds since the epoch
/// are exact in an `f64` until the year 285 million, so nothing is lost by the narrower type.
#[wasm_bindgen]
pub struct WasmDatedKeyPackage {
    public: Vec<u8>,
    not_after_secs: f64,
}

#[wasm_bindgen]
impl WasmDatedKeyPackage {
    /// The serialized PUBLIC key package, exactly as it is published.
    #[wasm_bindgen(getter)]
    pub fn public(&self) -> Vec<u8> {
        self.public.clone()
    }

    /// The instant it stops being usable, seconds since the UNIX epoch.
    #[wasm_bindgen(getter, js_name = notAfterSecs)]
    pub fn not_after_secs(&self) -> f64 {
        self.not_after_secs
    }
}

impl From<mls_core::DatedKeyPackage> for WasmDatedKeyPackage {
    fn from(d: mls_core::DatedKeyPackage) -> Self {
        Self {
            public: d.public,
            not_after_secs: d.not_after as f64,
        }
    }
}

static LOGGER: WebLogger = WebLogger;

// Call this once from JS
#[wasm_bindgen]
pub fn init_logger() {
    // Attempt to init logger. If fails (already init), ignore.
    let _ = log::set_logger(&LOGGER).map(|()| log::set_max_level(log::LevelFilter::Info));
}

/// ChaCha20 encrypt of a plain MLS CBOR snapshot with a base64-encoded 32-byte key, framed v1
/// (`mls_core::state_blob`: a header carrying the key fingerprint, then `[nonce (12) || ciphertext]`).
/// Safe to call from a Web Worker.
#[wasm_bindgen]
pub fn encrypt_mls_state_blob_with_key(
    plain_state: &[u8],
    key_b64: &str,
) -> Result<Vec<u8>, JsValue> {
    let key =
        mls_core::crypto::decode_base64_to_32_bytes(key_b64).map_err(|e| JsValue::from_str(&e))?;
    MlsManager::encrypt_state_blob_with_key(plain_state, &key)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// What `mls-core`'s deterministic reader says about a SEALED state blob, as a CODE - never a client.
///
/// Answers `"OPENED"` when the blob opens under the key and belongs to `user_id:device_id`, or the
/// verdict code `MlsError::state_verdict_code` assigns (`STATE_ALTERED`, `STATE_KEY_MISMATCH`,
/// `STATE_UNDECRYPTABLE`, `IDENTITY_MISMATCH`). REJECTS with the error's text for anything that is
/// not a verdict about the bytes (a malformed key, a codec failure): the caller must not read a
/// recovery into it.
///
/// It exists for ONE caller: the web, after WebCrypto refused a v2 blob (`loadAndInitWasm`), needs
/// to know whether the BYTES are at fault, and WebCrypto's `OperationError` names a failed tag and
/// an engine fault alike. The verdict used to be read by building a `WasmMlsClient` and matching the
/// thrown message against a regex; the classification now happens here, on the variant. The loaded
/// manager is dropped on return - a witness of the verdict, never a second load path.
#[wasm_bindgen]
pub fn state_blob_verdict(
    user_id: &str,
    device_id: &str,
    state_bytes: Vec<u8>,
    device_key_b64: &str,
) -> Result<String, JsValue> {
    let key = mls_core::crypto::decode_base64_to_32_bytes(device_key_b64)
        .map_err(|e| JsValue::from_str(&e))?;
    match MlsManager::load_with_key(user_id, device_id, Some(state_bytes), &key) {
        Ok(_) => Ok("OPENED".to_string()),
        Err(e) => match e.state_verdict_code() {
            Some(code) => {
                log::warn!("state_blob_verdict: the deterministic reader answers {code}");
                Ok(code.to_string())
            }
            None => Err(JsValue::from_str(&e.to_string())),
        },
    }
}

/// A failed state load as the JS object `{ code: string | null, message: string }` - the same two
/// fields the Tauri `initialiser_mls` command rejects with, so `mlsStateLoadErrorOf` (TypeScript)
/// builds ONE typed error from either boundary and never reads a recovery out of `message`.
fn state_load_refusal_to_js(refusal: StateLoadRefusal) -> JsValue {
    let obj = js_sys::Object::new();
    let code = refusal.code.map_or(JsValue::NULL, JsValue::from_str);
    let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("code"), &code);
    let _ = js_sys::Reflect::set(
        &obj,
        &JsValue::from_str("message"),
        &JsValue::from_str(&refusal.message),
    );
    obj.into()
}

// ----------------------------------------------------

/// `{ data: Uint8Array, sender: string | null, author: 'unsigned' | 'verified' | 'refused' }` for
/// one decrypted application message - the ONE shape both the single decrypt and the batch hand to
/// JavaScript, so the two cannot disagree on what a sender is called. `author` is the author-proof
/// verdict (`mls_core::authorship`); a proof is left at the end of `data` only when `verified`.
fn application_to_js(app: &mls_core::IncomingApplication) -> JsValue {
    let obj = js_sys::Object::new();
    let data = js_sys::Uint8Array::from(app.plaintext.as_slice());
    let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("data"), &data);
    let sender = app
        .sender_identity
        .as_deref()
        .map_or(JsValue::NULL, JsValue::from_str);
    let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("sender"), &sender);
    let _ = js_sys::Reflect::set(
        &obj,
        &JsValue::from_str("author"),
        &JsValue::from_str(app.author.code()),
    );
    obj.into()
}

/// A new v2 session's Ed25519 pair, `{secret, public}` (channel-encryption §21). Stateless: the
/// caller seals the secret into the session's encrypted blob, and nothing in WASM keeps it.
#[wasm_bindgen]
pub fn graine_session_keypair() -> Result<JsValue, JsValue> {
    let pair = mls_core::graine_signature::new_session_keypair()
        .map_err(|e| JsValue::from_str(e.code()))?;
    let obj = js_sys::Object::new();
    let secret = js_sys::Uint8Array::from(pair.secret.as_slice());
    let public = js_sys::Uint8Array::from(pair.public.as_slice());
    let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("secret"), &secret);
    let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("public"), &public);
    Ok(obj.into())
}

/// Signs a v2 message's `H || nonce || ciphertext`. Rejects with the engine's CODE, never a sentence.
#[wasm_bindgen]
pub fn graine_sign_with_session_key(secret: &[u8], message: &[u8]) -> Result<Vec<u8>, JsValue> {
    mls_core::graine_signature::sign_with_session_key(secret, message)
        .map_err(|e| JsValue::from_str(e.code()))
}

/// Verifies a session's or a device's signature: `valid`, or the refusal's code. Never throws for
/// a signature that does not verify - that is an answer, not a failure of the call.
#[wasm_bindgen]
pub fn graine_verify_signature(public_key: &[u8], message: &[u8], signature: &[u8]) -> String {
    match mls_core::graine_signature::verify_graine_signature(public_key, message, signature) {
        Ok(()) => "valid".to_string(),
        Err(e) => e.code().to_string(),
    }
}

/// Verifies a whole page's signatures in one call: `packed` is `packGraineSignatureChecks`'s
/// buffer, the answer one verdict per check in order, each exactly what `graine_verify_signature`
/// would have said. Rejects (with the decoder's sentence, a contract break and never a verdict) only
/// when the buffer does not parse.
#[wasm_bindgen]
pub fn graine_verify_signatures(packed: &[u8]) -> Result<Vec<String>, JsValue> {
    mls_core::graine_signature::verify_packed_graine_signatures(packed)
        .map(|verdicts| verdicts.into_iter().map(str::to_string).collect())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// A fresh X25519 pair for ONE history ask, `{secret, public}` (`mls_core::history_seal`).
/// Stateless: the asker keeps the secret beside its open ask, in memory, and nothing in WASM keeps it.
#[wasm_bindgen]
pub fn history_answer_keypair() -> Result<JsValue, JsValue> {
    let pair = mls_core::history_seal::history_answer_keypair()
        .map_err(|e| JsValue::from_str(e.code()))?;
    let obj = js_sys::Object::new();
    let secret = js_sys::Uint8Array::from(pair.secret.as_slice());
    let public = js_sys::Uint8Array::from(pair.public.as_slice());
    let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("secret"), &secret);
    let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("public"), &public);
    Ok(obj.into())
}

/// Seals a history answer's content to the asker's key, bound to `aad`. Rejects with the engine's
/// CODE (`HistorySealError::code`), never a sentence.
#[wasm_bindgen]
pub fn seal_history_answer(
    public_key: &[u8],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<Vec<u8>, JsValue> {
    mls_core::history_seal::seal_history_answer(public_key, aad, plaintext)
        .map_err(|e| JsValue::from_str(e.code()))
}

/// Opens a sealed history answer with the ask's secret. Rejects with the engine's CODE. The secret
/// is taken OWNED, so the copy wasm-bindgen makes in linear memory is zeroized on return rather than
/// freed with the bytes still in it.
#[wasm_bindgen]
pub fn open_history_answer(secret: Vec<u8>, aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, JsValue> {
    mls_core::history_seal::open_history_answer_owned(secret, aad, sealed)
        .map_err(|e| JsValue::from_str(e.code()))
}

// Wrapper structure exposed to JavaScript.
#[wasm_bindgen]
pub struct WasmMlsClient {
    // The manager lives inside the WASM instance.
    manager: MlsManager,
}

#[wasm_bindgen]
impl WasmMlsClient {
    /// Constructor called from JavaScript (e.g. new WasmMlsClient(...))
    ///
    /// When `device_key_b64` is provided with an encrypted state blob, the state is
    /// decrypted with the given key (ChaCha20-Poly1305 direct, no Argon2id). Otherwise,
    /// the state is loaded/created as plain CBOR.
    ///
    /// `state_was_expected` says whether the CALLER had reason to believe this device already held
    /// a state - true when the device id pre-existed this boot, false when it was minted just now.
    /// Nothing inside this constructor can derive it: a first enrolment and a device that lost its
    /// snapshot arrive here as the same pair of arguments. Passing it down is what lets the warning
    /// below accuse the second without crying over the first, which is why the parameter exists.
    #[wasm_bindgen(constructor)]
    pub fn new(
        user_id: &str,
        device_id: &str,
        state_bytes: Option<Vec<u8>>,
        device_key_b64: Option<String>,
        state_was_expected: bool,
    ) -> Result<WasmMlsClient, JsValue> {
        // Redirect Rust panics to the browser console.
        console_error_panic_hook::set_once();

        // Identifiers are truncated to eight characters, as they are everywhere else in this
        // client's logs. A full 64-character user id next to a full device id is what a debugging
        // session prints, and this line runs on EVERY construction - several times per page load.
        log::info!(
            "WasmMlsClient::new called for user: {} device: {}",
            user_id.chars().take(8).collect::<String>(),
            device_id.chars().take(8).collect::<String>()
        );

        let manager = if let (Some(blob), Some(key_b64)) =
            (state_bytes.clone(), device_key_b64.clone())
        {
            log::info!("Loading encrypted state with device key");
            let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64)
                .map_err(|e| state_load_refusal_to_js(StateLoadRefusal::from(e)))?;
            MlsManager::load_with_key(user_id, device_id, Some(blob), &key)
                .map_err(|e| state_load_refusal_to_js(StateLoadRefusal::from(e)))?
        } else {
            if state_bytes.is_none() && device_key_b64.is_some() && state_was_expected {
                log::warn!(
                    "device_key_b64 provided but no encrypted state - key ignored, creating fresh state"
                );
            }
            log::info!("Loading/Creating clean state");
            MlsManager::load_or_create(user_id, device_id, state_bytes)
                .map_err(|e| state_load_refusal_to_js(StateLoadRefusal::from(e)))?
        };

        Ok(WasmMlsClient { manager })
    }

    /// What the `KeyPackage` label in the composition line is actually MADE of, as one log line.
    ///
    /// WHY THE CALLER PASSES THE CLOCK. `mls-core` compiles to `wasm32-unknown-unknown`, where
    /// `SystemTime::now()` PANICS rather than erroring - that took MLS init down for every web user
    /// in v0.16.4. So the crate reads no clock on any target and the `_at` form takes one; this is
    /// the browser's, `Date.now() / 1000`, read where reading a clock is allowed.
    ///
    /// WHY IT IS A METHOD AND NOT A LINE IN THE CONSTRUCTOR. The composition summary beside it is
    /// one pass over a map already in memory; this walks and DESERIALISES every stored bundle, and
    /// on the profile that motivated it that is a thousand of them. `WasmMlsClient::new` runs on the
    /// start-up path, several times per page load, and an O(n) diagnostic does not belong in front
    /// of the connected badge - a 5.7 MB font taught that lesson on 2026-09-16 and it does not need
    /// teaching twice. The caller invokes this once MLS is ready.
    ///
    /// WHAT IT ANSWERS, AND IT IS THE OPEN QUESTION RATHER THAN A CURIOSITY. The count alone names
    /// no remedy: expired debt, superseded fallbacks and a revoked pool stack into one number and
    /// are reclaimed by three different mechanisms. `expired` is the one that decides whether there
    /// is anything to do at all - large, and the 84-day prune is already draining this and the
    /// steady state is far below the count; near zero, and the bound is not binding on this profile.
    #[wasm_bindgen]
    pub fn key_package_census(&self, now_secs: f64) -> String {
        // A negative or non-finite clock is the caller's bug, not a reason to panic inside the
        // engine: `as u64` on either is a saturating cast in Rust, so this degrades to the epoch
        // and the line reads 0 expired rather than taking MLS down. The line names it so the
        // reading is not mistaken for a measurement.
        if !now_secs.is_finite() || now_secs < 0.0 {
            log::warn!("key_package_census: caller passed {now_secs} as a clock; refusing to read");
            return "unavailable (caller's clock is not a time)".to_string();
        }
        self.manager.key_package_census_summary_at(now_secs as u64)
    }

    /// Signs a v2 session ENDORSEMENT with this device's MLS credential key (channel-encryption §21).
    #[wasm_bindgen]
    pub fn sign_with_device_credential(&self, message: &[u8]) -> Result<Vec<u8>, JsValue> {
        self.manager
            .sign_with_device_credential(message)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// The signature key the TREE of `group_id` holds for the leaf `identity` (`userId:deviceId`), or
    /// `undefined` when no leaf carries it - what a v2 endorsement is checked against (section 21).
    #[wasm_bindgen]
    pub fn member_signature_key(
        &self,
        group_id: String,
        identity: String,
    ) -> Result<Option<Vec<u8>>, JsValue> {
        self.manager
            .member_signature_key(&group_id, &identity)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// `{ runId, epoch, epochFingerprint }` for `group_id`'s CURRENT epoch - the clean run Graine's
    /// outbound rotation reads before reusing a session across an epoch move (`graine_run.rs`).
    /// `&mut`: a run that does not cover the current epoch is replaced by one that starts now.
    #[wasm_bindgen]
    pub fn graine_run(&mut self, group_id: String) -> Result<JsValue, JsValue> {
        let reading = self
            .manager
            .graine_run(&group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let obj = js_sys::Object::new();
        let _ = js_sys::Reflect::set(
            &obj,
            &JsValue::from_str("runId"),
            &JsValue::from_str(&reading.run_id),
        );
        let _ = js_sys::Reflect::set(
            &obj,
            &JsValue::from_str("epoch"),
            &JsValue::from_f64(reading.epoch as f64),
        );
        let _ = js_sys::Reflect::set(
            &obj,
            &JsValue::from_str("epochFingerprint"),
            &JsValue::from_str(&reading.epoch_fingerprint),
        );
        Ok(obj.into())
    }

    // Create a group
    #[wasm_bindgen]
    pub fn create_group(&mut self, group_id: String) -> Result<(), JsValue> {
        log::info!("create_group: {}", group_id);
        self.manager
            .create_group(group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Creates a CONVERSATION that says what it is: `kind_parts` is `["group"]` or
    /// `["direct", userA, userB]` (canonical ids). Signed into the group context once the marker
    /// gate of `mls_core::conversation_kind` is open; created exactly as `create_group` while shut.
    #[wasm_bindgen]
    pub fn create_group_of_kind(
        &mut self,
        group_id: String,
        kind_parts: Vec<String>,
    ) -> Result<(), JsValue> {
        log::info!("create_group_of_kind: {}", group_id);
        self.manager
            .create_group_of_kind_parts(group_id, &kind_parts)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Forgets the kind this device holds for a group that ended for good (see
    /// `MlsManager::release_held_kind`); never for a heal's forget.
    #[wasm_bindgen]
    pub fn release_held_kind(&mut self, group_id: String) {
        self.manager.release_held_kind(&group_id);
    }

    /// What the signed group context says the conversation is: `[]` (no marker, a legacy group),
    /// `["group"]`, `["direct", a, b]` or `["unreadable"]`.
    #[wasm_bindgen]
    pub fn get_conversation_kind(&self, group_id: String) -> Result<Vec<String>, JsValue> {
        self.manager
            .conversation_kind_of(&group_id)
            .map(|r| r.to_parts())
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn get_groups(&self) -> js_sys::Array {
        let groups = self.manager.get_known_groups();
        let arr = js_sys::Array::new();
        for g in groups {
            arr.push(&JsValue::from_str(&g));
        }
        arr
    }

    #[wasm_bindgen]
    pub fn forget_group(&mut self, group_id: String, min_epoch: f64) {
        // f64 at the JS boundary (wasm-bindgen has no u64 -> number; f64 is exact for any
        // realistic epoch, <= 2^53). Convert back to u64 (source width). [[S4]]
        log::info!("forget_group: {}, min_epoch={}", group_id, min_epoch);
        self.manager.forget_group(&group_id, min_epoch as u64);
    }

    /// Returns the current MLS epoch for a group as an f64 (a plain JS `number`). wasm-bindgen has
    /// no u64 -> JS number mapping (it would yield a BigInt); f64 represents every epoch exactly up
    /// to 2^53, far beyond any realistic group lifetime, so there is no truncation. [[S4]]
    #[wasm_bindgen]
    pub fn get_epoch(&self, group_id: String) -> Result<f64, JsValue> {
        let epoch = self
            .manager
            .get_epoch(&group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(epoch as f64)
    }

    /// Whether this device is still a member (false once a Remove commit naming it was applied).
    /// See `MlsManager::is_group_active`: this is the fact that makes an eviction knowable at the
    /// commit instead of at the refused send.
    #[wasm_bindgen]
    pub fn is_group_active(&self, group_id: String) -> Result<bool, JsValue> {
        self.manager
            .is_group_active(&group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Save state (returns a Uint8Array in JS).
    ///
    /// When `device_key_b64` is provided, the state is encrypted with ChaCha20-Poly1305
    /// using the given key (no Argon2id). Otherwise, the state is saved as plain CBOR
    /// (legacy/dev fallback).
    #[wasm_bindgen]
    pub fn save_state(&self, device_key_b64: Option<String>) -> Result<Vec<u8>, JsValue> {
        if let Some(key_b64) = device_key_b64 {
            let key = mls_core::crypto::decode_base64_to_32_bytes(&key_b64)
                .map_err(|e| JsValue::from_str(&e))?;
            self.manager
                .save_encrypted_with_key(&key)
                .map_err(|e| JsValue::from_str(&e.to_string()))
        } else {
            self.manager
                .save_state()
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }
    }

    /// Applies the app's staged ledger changes, `{ "key": "value" | null }` as JSON, to the state the
    /// next `save_state` exports (`mls_core::app_ledgers`). Returns how many keys changed.
    #[wasm_bindgen]
    pub fn apply_app_ledgers(&mut self, changes_json: &str) -> Result<u32, JsValue> {
        self.manager
            .apply_app_ledgers_json(changes_json)
            .map(|n| n as u32)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Every ledger the state carries, as a JSON object of strings.
    #[wasm_bindgen]
    pub fn app_ledgers(&self) -> String {
        self.manager.app_ledgers_json()
    }

    /// Takes `live`'s ledgers into this client, which is about to replace it - see
    /// `MlsManager::adopt_app_ledgers` for why a swap must carry them.
    #[wasm_bindgen]
    pub fn adopt_app_ledgers(&mut self, live: &WasmMlsClient) {
        self.manager.adopt_app_ledgers(&live.manager);
    }

    /// The device's STATIC fallback. Reusable: the delivery service serves this one package to
    /// every peer that finds the one-time pool empty, and an ordinary KeyPackage would be consumed
    /// by the first Welcome built on it.
    #[wasm_bindgen]
    pub fn generate_last_resort_key_package(&self) -> Result<WasmDatedKeyPackage, JsValue> {
        log::info!("generate_last_resort_key_package");
        self.manager
            .generate_last_resort_key_package()
            .map(WasmDatedKeyPackage::from)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn generate_key_packages(&self, count: usize) -> Result<Vec<WasmDatedKeyPackage>, JsValue> {
        log::info!("generate_key_packages count={}", count);
        Ok(self
            .manager
            .generate_key_packages(count)
            .map_err(|e| JsValue::from_str(&e.to_string()))?
            .into_iter()
            .map(WasmDatedKeyPackage::from)
            .collect())
    }

    /// The last-resort package this device already holds and can still publish, if any.
    ///
    /// `None` means the device must mint: no held package has half its lifetime left (see
    /// `MlsManager::existing_last_resort_key_package`). The clock is a parameter because
    /// this crate must never read one - `SystemTime::now()` panics on wasm and took every web
    /// login down in v0.16.4.
    #[wasm_bindgen]
    pub fn existing_last_resort_key_package(
        &self,
        now_secs: u64,
    ) -> Result<Option<WasmDatedKeyPackage>, JsValue> {
        self.manager
            .existing_last_resort_key_package(now_secs)
            .map(|d| d.map(WasmDatedKeyPackage::from))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn key_package_has_private(&self, key_package_bytes: Vec<u8>) -> Result<bool, JsValue> {
        self.manager
            .key_package_has_private(&key_package_bytes)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Whether a public key package lists the conversation-kind type (false = pre-phase-1).
    #[wasm_bindgen]
    pub fn key_package_lists_conversation_kind(
        &self,
        key_package_bytes: Vec<u8>,
    ) -> Result<bool, JsValue> {
        self.manager
            .key_package_lists_conversation_kind(&key_package_bytes)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Drops the private bundles for key packages the SERVER reported deleting.
    ///
    /// The caller passes exactly what the purge returned and never a set it worked out itself -
    /// see `MlsManager::forget_key_packages` for why that is the entire safety argument.
    ///
    /// @returns how many private bundles were actually found and forgotten
    #[wasm_bindgen]
    pub fn forget_key_packages(
        &mut self,
        key_packages: Vec<js_sys::Uint8Array>,
    ) -> Result<usize, JsValue> {
        let publics: Vec<Vec<u8>> = key_packages.iter().map(|a| a.to_vec()).collect();
        let outcome = self
            .manager
            .forget_key_packages(&publics)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        log::info!(
            "forget_key_packages: {} forgotten, {} not held, {} unreadable",
            outcome.forgotten,
            outcome.not_held,
            outcome.unreadable
        );
        Ok(outcome.forgotten)
    }

    /// Stages ONE commit that removes the device `identity`'s leaf and adds it back from
    /// `key_package`, without merging (C7-A). Returns `[commit, welcome, group_info]` - see
    /// `MlsManager::replace_device_with_base`. `intent` is recorded with the staged commit in the
    /// SAME call (`MlsManager::replace_device_recorded`), as every gated stage's is.
    #[wasm_bindgen]
    pub fn replace_device(
        &mut self,
        group_id: String,
        identity: String,
        key_package: Vec<u8>,
        intent: Vec<u8>,
    ) -> Result<js_sys::Array, JsValue> {
        let record = self
            .manager
            .replace_device_recorded(&group_id, &identity, &key_package, intent)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let array = js_sys::Array::new();
        array.push(&js_sys::Uint8Array::from(&record.commit[..]));
        array.push(&js_sys::Uint8Array::from(&record.welcome[..]));
        array.push(&js_sys::Uint8Array::from(&record.group_info[..]));
        Ok(array)
    }

    /// Add multiple members in a single commit (single epoch increment). Stage-only (C7-A): the
    /// commit is NOT merged - the caller validates it server-side then merge/clear, and reads the
    /// post-merge ratchet tree via `export_ratchet_tree`.
    /// `key_packages` is a JS Array of Uint8Array.
    /// Returns [commit: Uint8Array, welcome: Uint8Array, added_indices: number[],
    /// skipped: {index: number, reason: string}[], group_info: Uint8Array]. `group_info` is the
    /// external-join base for the epoch the staged commit CREATES: the caller submits it WITH the
    /// commit so the server stores it atomically with the epoch advance (COMM-22), and never
    /// publishes it alone.
    /// `added_indices` lists, in order, the positions within the input `key_packages` array that
    /// were actually included in the commit - positions skipped (invalid, or already a member of
    /// the group) are omitted rather than collapsing to a bare count, so the caller can correctly
    /// map indices back to its own per-device bookkeeping. `skipped` lists the position of every
    /// KeyPackage dropped because it was **invalid/undeserializable** (not the already-member
    /// dedup) together with its typed reason (`SkippedKeyPackageReason` wire name), so the caller
    /// can surface a non-silent member loss and say why. [[C5]]
    ///
    /// `intent` is the client's description of the commit, recorded with it in the SAME call
    /// (`MlsManager::add_members_recorded`): no checkpoint can hold this staged commit without the
    /// bytes it is submitted with.
    /// `expected_identities[i]` is the `userId:deviceId` `key_packages[i]` was fetched for: a package
    /// naming another device, or the right one under a key this device never pinned for it, is
    /// skipped (`identity-mismatch`, `signature-key-changed` - see `mls_core::device_trust`). An
    /// EMPTY package is kept at its position and skipped as `undecodable`, so every index the caller
    /// reads back still names the device it passed there.
    #[wasm_bindgen]
    pub fn add_members_bulk(
        &mut self,
        group_id: String,
        key_packages: js_sys::Array,
        expected_identities: js_sys::Array,
        intent: Vec<u8>,
    ) -> Result<js_sys::Array, JsValue> {
        log::info!(
            "add_members_bulk to group: {} ({} key packages)",
            group_id,
            key_packages.length()
        );

        // Convert JS Array<Uint8Array> -> Vec<Vec<u8>>, position for position.
        let kp_vecs: Vec<Vec<u8>> = key_packages
            .iter()
            .map(|v| js_sys::Uint8Array::from(v).to_vec())
            .collect();
        let kp_slices: Vec<&[u8]> = kp_vecs.iter().map(|v| v.as_slice()).collect();
        // A non-string expectation is an empty one, which names no device and so refuses its package.
        let expected: Vec<String> = expected_identities
            .iter()
            .map(|v| v.as_string().unwrap_or_default())
            .collect();
        let expected_refs: Vec<&str> = expected.iter().map(String::as_str).collect();

        let (record, skipped) = self
            .manager
            .add_members_recorded(&group_id, &kp_slices, &expected_refs, intent)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;

        let array = js_sys::Array::new();
        array.push(&js_sys::Uint8Array::from(&record.commit[..]));
        if record.welcome.is_empty() {
            array.push(&JsValue::UNDEFINED);
        } else {
            array.push(&js_sys::Uint8Array::from(&record.welcome[..]));
        }
        let indices_array = js_sys::Array::new();
        for idx in &record.added_indices {
            indices_array.push(&JsValue::from_f64(*idx as f64));
        }
        array.push(&indices_array);
        let skipped_array = js_sys::Array::new();
        for entry in skipped {
            // `{ index, reason }`, the same shape the Tauri command serialises, `reason` being the
            // typed `SkippedKeyPackageReason` wire name.
            let obj = js_sys::Object::new();
            js_sys::Reflect::set(
                &obj,
                &"index".into(),
                &JsValue::from_f64(entry.index as f64),
            )?;
            js_sys::Reflect::set(
                &obj,
                &"reason".into(),
                &JsValue::from_str(entry.reason.as_str()),
            )?;
            skipped_array.push(&obj);
        }
        array.push(&skipped_array);
        array.push(&js_sys::Uint8Array::from(&record.group_info[..]));
        Ok(array)
    }

    /// Whether `key_package` may be added as `expected_identity` (`userId:deviceId`), without
    /// staging anything: `"first-sight"` / `"pinned"` when it may, otherwise the skip reason's wire
    /// name an Add would refuse it with. See `MlsManager::vet_key_package`.
    #[wasm_bindgen]
    pub fn vet_key_package(&self, key_package: Vec<u8>, expected_identity: String) -> String {
        self.manager
            .vet_key_package(&key_package, &expected_identity)
            .to_string()
    }

    /// The identity of the leaf of `group_id` carrying `key_package`'s signature key, or
    /// `undefined` - who holds the key an Add was refused as a duplicate of. See
    /// `MlsManager::leaf_holding_key_of`.
    #[wasm_bindgen]
    pub fn leaf_holding_key_of(
        &self,
        group_id: String,
        key_package: Vec<u8>,
    ) -> Result<Option<String>, JsValue> {
        self.manager
            .leaf_holding_key_of(&group_id, &key_package)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// The pin of `user_id:device_id` as `{ keys: Uint8Array[], anchored, reaffirmations }`, or
    /// `undefined` for a device never seen - "unverified", never "forged". See
    /// `MlsManager::pinned_signature_keys`.
    #[wasm_bindgen]
    pub fn pinned_signature_keys(
        &self,
        user_id: String,
        device_id: String,
    ) -> Option<js_sys::Object> {
        self.manager
            .pinned_signature_keys(&user_id, &device_id)
            .map(|pin| {
                let keys: js_sys::Array = pin
                    .keys
                    .iter()
                    .map(|k| JsValue::from(js_sys::Uint8Array::from(k.as_slice())))
                    .collect();
                let obj = js_sys::Object::new();
                let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("keys"), &keys);
                let _ = js_sys::Reflect::set(
                    &obj,
                    &JsValue::from_str("anchored"),
                    &JsValue::from_bool(pin.anchored),
                );
                let _ = js_sys::Reflect::set(
                    &obj,
                    &JsValue::from_str("reaffirmations"),
                    &JsValue::from_f64(pin.reaffirmations as f64),
                );
                obj
            })
    }

    /// The epochs at which this device saw `user_id` leave `group_id`'s tree, oldest first, as
    /// numbers (exact below 2^53, as `get_epoch`). See `MlsManager::removal_epochs`.
    #[wasm_bindgen]
    pub fn removal_epochs(&self, group_id: String, user_id: String) -> Vec<f64> {
        self.manager
            .removal_epochs(&group_id, &user_id)
            .into_iter()
            .map(|e| e as f64)
            .collect()
    }

    /// What this device can prove, alone, about `user_id` having been a member of `group_id`, as JSON
    /// `{ firstSeenEpoch, watchedFromEpoch }` (each a number or `null`). See
    /// `MlsManager::membership_evidence`.
    #[wasm_bindgen]
    pub fn membership_evidence(
        &self,
        group_id: String,
        user_id: String,
    ) -> Result<String, JsValue> {
        mls_core::member_sightings::evidence_json(
            &self.manager.membership_evidence(&group_id, &user_id),
        )
        .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Every device event recorded since the last call, as a JSON array of
    /// `{ groupId, epoch, identity, keyFingerprint, trust, addedBy }`, and forgets them. See
    /// `mls_core::device_trust::DeviceEvent`.
    #[wasm_bindgen]
    pub fn take_device_events(&mut self) -> Result<String, JsValue> {
        let events = self.manager.take_device_events();
        mls_core::device_trust::events_json(&events).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn process_welcome(
        &mut self,
        welcome_bytes: Vec<u8>,
        ratchet_tree_bytes: Option<Vec<u8>>,
    ) -> Result<String, JsValue> {
        log::info!("process_welcome ({} bytes)", welcome_bytes.len());
        self.manager
            .process_welcome(&welcome_bytes, ratchet_tree_bytes.as_deref())
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Encrypts a proto-encoded AppMessage WITH its author's signature appended
    /// (`mls_core::authorship`). Returns `{ ciphertext: Uint8Array, authorProof: Uint8Array }`;
    /// `authorProof` is the encoded proof, which the sender stores on its own copy so a history
    /// bundle it later writes carries the same proof its peers received.
    #[wasm_bindgen]
    pub fn send_authored_message_bytes(
        &mut self,
        group_id: String,
        message_bytes: Vec<u8>,
    ) -> Result<JsValue, JsValue> {
        log::debug!(
            "send_authored_message_bytes to group: {} ({} bytes)",
            group_id,
            message_bytes.len()
        );
        let frame = self
            .manager
            .send_authored_message(&group_id, &message_bytes)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let obj = js_sys::Object::new();
        let ciphertext = js_sys::Uint8Array::from(frame.ciphertext.as_slice());
        let proof = js_sys::Uint8Array::from(frame.author_proof.as_slice());
        let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("ciphertext"), &ciphertext);
        let _ = js_sys::Reflect::set(&obj, &JsValue::from_str("authorProof"), &proof);
        Ok(obj.into())
    }

    /// Hands over the fork findings recorded since the last call (`mls_core::fork_check`), as an
    /// array of `{ kind, groupId, epoch, peer, detail }`. `kind` is `fork`, `unproven` or
    /// `contradiction`.
    #[wasm_bindgen]
    pub fn take_fork_findings(&self) -> js_sys::Array {
        let out = js_sys::Array::new();
        for f in self.manager.take_fork_findings() {
            let obj = js_sys::Object::new();
            let _ = js_sys::Reflect::set(&obj, &"kind".into(), &f.kind.code().into());
            let _ = js_sys::Reflect::set(&obj, &"groupId".into(), &f.group_id.as_str().into());
            let _ = js_sys::Reflect::set(&obj, &"epoch".into(), &JsValue::from_f64(f.epoch as f64));
            let _ = js_sys::Reflect::set(&obj, &"peer".into(), &f.peer.as_str().into());
            let _ = js_sys::Reflect::set(&obj, &"detail".into(), &f.detail.as_str().into());
            out.push(&obj);
        }
        out
    }

    /// Advances the send ratchet by `count` generations without emitting anything, repairing a
    /// snapshot that was restored behind frames this device had already sent. See
    /// `MlsManager::skip_send_generations` for why it encrypts and why over-shooting is safe.
    #[wasm_bindgen]
    pub fn skip_send_generations(&mut self, group_id: String, count: u32) -> Result<u32, JsValue> {
        self.manager
            .skip_send_generations(&group_id, count)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub fn export_secret(
        &self,
        group_id: String,
        label: String,
        context: Option<Vec<u8>>,
        key_len: usize,
    ) -> Result<Vec<u8>, JsValue> {
        log::info!(
            "export_secret: {} label={} len={}",
            group_id,
            label,
            key_len
        );
        let ctx = context.unwrap_or(vec![]);
        self.manager
            .export_secret(&group_id, &label, &ctx, key_len)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// `export_secret` plus the epoch it ran at, read atomically with it: `{ secret: Uint8Array,
    /// epoch: number }`. The call key id is derived from THIS epoch, never from a separate read.
    #[wasm_bindgen]
    pub fn export_secret_at_epoch(
        &self,
        group_id: String,
        label: String,
        context: Option<Vec<u8>>,
        key_len: usize,
    ) -> Result<JsValue, JsValue> {
        log::debug!(
            "export_secret_at_epoch: {} label={} len={}",
            group_id,
            label,
            key_len
        );
        let ctx = context.unwrap_or(vec![]);
        let (secret, epoch) = self
            .manager
            .export_secret_at_epoch(&group_id, &label, &ctx, key_len)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let out = js_sys::Object::new();
        js_sys::Reflect::set(
            &out,
            &"secret".into(),
            &js_sys::Uint8Array::from(secret.as_slice()),
        )?;
        js_sys::Reflect::set(&out, &"epoch".into(), &JsValue::from_f64(epoch as f64))?;
        Ok(out.into())
    }

    /// Decrypts one MLS frame. Returns `null` for a commit or proposal, otherwise
    /// `{ data: Uint8Array, sender: string | null }`: the proto-encoded AppMessage and the sender
    /// OpenMLS verified it against (`userId:deviceId`) - the one sender a client may believe
    /// (channel-encryption section 21).
    #[wasm_bindgen]
    pub fn process_incoming_message_with_sender(
        &mut self,
        group_id: String,
        message_bytes: Vec<u8>,
    ) -> Result<JsValue, JsValue> {
        log::debug!(
            "process_incoming_message_with_sender for group: {} ({} bytes)",
            group_id,
            message_bytes.len()
        );
        let app = self
            .manager
            .process_incoming_message_with_sender(&group_id, &message_bytes)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(match app {
            Some(app) => application_to_js(&app),
            None => JsValue::NULL,
        })
    }

    /// [`Self::process_incoming_message_with_sender`] for a KEY-GROUP frame: an application
    /// message's plaintext is kept in the state's ledgers under `keep_as` in the same call that
    /// spends its generation (`MlsManager::process_incoming_message_kept`, mls-desync-prevention
    /// section 11). Same answer shape.
    #[wasm_bindgen]
    pub fn process_incoming_message_kept(
        &mut self,
        group_id: String,
        message_bytes: Vec<u8>,
        keep_as: String,
    ) -> Result<JsValue, JsValue> {
        log::debug!(
            "process_incoming_message_kept for group: {} ({} bytes)",
            group_id,
            message_bytes.len()
        );
        let app = self
            .manager
            .process_incoming_message_kept(&group_id, &message_bytes, &keep_as)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(match app {
            Some(app) => application_to_js(&app),
            None => JsValue::NULL,
        })
    }

    /// Decrypts a batch of MLS ciphertexts for one group in ratchet order, in a single
    /// JS<->WASM crossing. Per-message failures are captured instead of aborting the whole
    /// batch, so the caller can map each outcome independently (history catch-up path).
    ///
    /// `messages` is a JS Array of `Uint8Array`. Returns a JS Array of plain objects, one
    /// per input, preserving order:
    /// - `{ ok: true, data: Uint8Array, sender: string | null }` decrypted application plaintext
    ///   and its verified sender,
    /// - `{ ok: true, data: null }` control message with no plaintext,
    /// - `{ ok: false, error: string }` recoverable per-message decrypt error.
    #[wasm_bindgen]
    pub fn process_incoming_messages_batch(
        &mut self,
        group_id: String,
        messages: js_sys::Array,
    ) -> js_sys::Array {
        log::debug!(
            "process_incoming_messages_batch for group: {} ({} messages)",
            group_id,
            messages.length()
        );

        let mut rust_messages = Vec::with_capacity(messages.length() as usize);
        for entry in messages.iter() {
            rust_messages.push(js_sys::Uint8Array::new(&entry).to_vec());
        }
        let message_refs: Vec<&[u8]> = rust_messages.iter().map(|v| v.as_slice()).collect();
        let outcomes = self
            .manager
            .process_incoming_messages(&group_id, &message_refs);

        let ok_key = JsValue::from_str("ok");
        let data_key = JsValue::from_str("data");
        let error_key = JsValue::from_str("error");
        let results = js_sys::Array::new();

        for outcome in outcomes {
            let obj = match outcome {
                Ok(Some(app)) => {
                    let obj = js_sys::Object::from(application_to_js(&app));
                    let _ = js_sys::Reflect::set(&obj, &ok_key, &JsValue::TRUE);
                    obj
                }
                Ok(None) => {
                    let obj = js_sys::Object::new();
                    let _ = js_sys::Reflect::set(&obj, &ok_key, &JsValue::TRUE);
                    let _ = js_sys::Reflect::set(&obj, &data_key, &JsValue::NULL);
                    obj
                }
                // Every error is REPORTED, `SecretReuse` included. It used to answer
                // "nothing to show" here, on the argument that a consumed generation during a
                // history REPLAY is the expected case - which is true, and was still the wrong
                // place to decide it. Whether this frame is one already read or one lost to a
                // rewound sender is settled by its own bytes against the seen-frame ledger, which
                // lives in `history.ts`; this layer has neither, so it must report and not rule.
                // Mirrors `map_decrypt_outcome` on native - the two paths must not diverge on the
                // same frame (WP-PENDING-2).
                Err(e) => {
                    let obj = js_sys::Object::new();
                    let _ = js_sys::Reflect::set(&obj, &ok_key, &JsValue::FALSE);
                    let _ =
                        js_sys::Reflect::set(&obj, &error_key, &JsValue::from_str(&e.to_string()));
                    obj
                }
            };
            results.push(&obj);
        }
        results
    }

    /// Every leaf identity (`userId:deviceId`) currently in the group's ratchet tree.
    ///
    /// The tree is the only authority on who can read a group. The delivery service's membership
    /// rows answer who it will ROUTE to, which is a different question and can be empty for a group
    /// whose tree is full - so a reconciliation that decides whether a leaf still belongs reads
    /// this, and a routing table never stands in for it.
    #[wasm_bindgen]
    pub fn get_member_identities(&self, group_id: String) -> Result<js_sys::Array, JsValue> {
        let identities = self
            .manager
            .member_identities(&group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(identities
            .into_iter()
            .map(|id| JsValue::from_str(&id))
            .collect())
    }

    /// Classifies `group_id` for the admission rule (`mls_core::admission`): `"closed"` for a
    /// conversation, `"open"` for a community or salon key group, whose members enter by external
    /// commit by design. Any other name is rejected. The caller checkpoints the state after it.
    #[wasm_bindgen]
    pub fn set_admission_policy(
        &mut self,
        group_id: String,
        policy: String,
    ) -> Result<(), JsValue> {
        let policy = mls_core::AdmissionPolicy::parse(&policy)
            .ok_or_else(|| JsValue::from_str(&format!("unknown admission policy '{policy}'")))?;
        self.manager.set_admission_policy(&group_id, policy);
        Ok(())
    }

    /// Remove all devices of one or more users from a group.
    /// `user_ids` is a JS Array of strings (usernames/identities).
    /// Returns [commit: Uint8Array, group_info: Uint8Array]: the commit to broadcast to remaining
    /// group members, and the external-join base for the epoch it creates (submitted with it).
    /// Recorded with `intent` in the same call (`MlsManager::remove_members_for_users_recorded`).
    #[wasm_bindgen]
    pub fn remove_members(
        &mut self,
        group_id: String,
        user_ids: js_sys::Array,
        intent: Vec<u8>,
    ) -> Result<js_sys::Array, JsValue> {
        let ids: Vec<String> = user_ids.iter().filter_map(|v| v.as_string()).collect();
        log::info!("remove_members from group: {} (users: {:?})", group_id, ids);
        let id_slices: Vec<&str> = ids.iter().map(|s| s.as_str()).collect();
        let record = self
            .manager
            .remove_members_for_users_recorded(&group_id, &id_slices, intent)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(commit_and_base(&record.commit, &record.group_info))
    }

    /// Remove specific device leaves by their `userId:deviceId` identity string.
    /// Only removes the targeted leaves, leaving other devices of the same user intact.
    /// Returns [commit, group_info] like `remove_members`, and is recorded with `intent` the same way.
    #[wasm_bindgen]
    pub fn remove_members_by_device(
        &mut self,
        group_id: String,
        device_identities: js_sys::Array,
        intent: Vec<u8>,
    ) -> Result<js_sys::Array, JsValue> {
        let ids: Vec<String> = device_identities
            .iter()
            .filter_map(|v| v.as_string())
            .collect();
        log::info!(
            "remove_members_by_device from group: {} (devices: {:?})",
            group_id,
            ids
        );
        let id_slices: Vec<&str> = ids.iter().map(|s| s.as_str()).collect();
        let record = self
            .manager
            .remove_members_for_devices_recorded(&group_id, &id_slices, intent)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(commit_and_base(&record.commit, &record.group_info))
    }

    /// Stages a refresh of this device's own leaf: an empty commit with a path and NO proposal
    /// (`MlsManager::stage_self_update_recorded`), recorded with `intent` in the same call. Returns
    /// [commit, group_info] like `remove_members`; merged or cleared by the caller on the server's
    /// answer.
    #[wasm_bindgen]
    pub fn self_update(
        &mut self,
        group_id: String,
        intent: Vec<u8>,
    ) -> Result<js_sys::Array, JsValue> {
        log::info!("self_update on group: {}", group_id);
        let record = self
            .manager
            .stage_self_update_recorded(&group_id, intent)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(commit_and_base(&record.commit, &record.group_info))
    }

    /// When this device's leaf in `group_id` was minted, in Unix seconds, or `undefined` once a
    /// commit replaced it (`MlsManager::own_leaf_minted_at`). An `f64`, not a `u64`: wasm-bindgen
    /// would hand a `u64` to JS as a BigInt, and a seconds count fits a double exactly.
    #[wasm_bindgen]
    pub fn own_leaf_minted_at(&self, group_id: String) -> Result<Option<f64>, JsValue> {
        self.manager
            .own_leaf_minted_at(&group_id)
            .map(|minted| minted.map(|s| s as f64))
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// The HPKE encryption key of this device's leaf in `group_id`, which names the leaf, or
    /// `undefined` when the tree holds none (`MlsManager::own_leaf_encryption_key`).
    #[wasm_bindgen]
    pub fn own_leaf_encryption_key(&self, group_id: String) -> Result<Option<Vec<u8>>, JsValue> {
        self.manager
            .own_leaf_encryption_key(&group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Whether this device's current context in `group_id` is the one the served base
    /// `group_info` describes - same epoch, tree hash and transcript hash
    /// (`MlsManager::own_context_matches_base`). Gates the periodic refresh against a fork.
    #[wasm_bindgen]
    pub fn own_context_matches_base(
        &self,
        group_id: String,
        group_info: Vec<u8>,
    ) -> Result<bool, JsValue> {
        self.manager
            .own_context_matches_base(&group_id, &group_info)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// The record of `group_id`'s staged commit (`MlsManager::pending_submission`):
    /// `["none"]`, `["unreadable"]`, or
    /// `["recorded", intent, baseEpoch, commit, groupInfo, welcome | undefined, addedIndices]`.
    /// The status is the first element, so the caller branches on a value, never on an error.
    #[wasm_bindgen]
    pub fn pending_submission(&self, group_id: String) -> js_sys::Array {
        let out = js_sys::Array::new();
        match self.manager.pending_submission(&group_id) {
            PendingSubmissionRead::None => {
                out.push(&JsValue::from_str("none"));
            }
            PendingSubmissionRead::Unreadable => {
                out.push(&JsValue::from_str("unreadable"));
            }
            PendingSubmissionRead::Recorded(r) => {
                out.push(&JsValue::from_str("recorded"));
                out.push(&js_sys::Uint8Array::from(&r.intent[..]));
                // A double, not a BigInt: an epoch fits one exactly.
                out.push(&JsValue::from_f64(r.base_epoch as f64));
                out.push(&js_sys::Uint8Array::from(&r.commit[..]));
                out.push(&js_sys::Uint8Array::from(&r.group_info[..]));
                if r.welcome.is_empty() {
                    out.push(&JsValue::UNDEFINED);
                } else {
                    out.push(&js_sys::Uint8Array::from(&r.welcome[..]));
                }
                let indices = js_sys::Array::new();
                for i in r.added_indices {
                    indices.push(&JsValue::from_f64(i as f64));
                }
                out.push(&indices);
            }
        }
        out
    }

    /// Every group holding a staged commit (`MlsManager::groups_with_pending_commit`).
    #[wasm_bindgen]
    pub fn groups_with_pending_commit(&self) -> Vec<String> {
        self.manager.groups_with_pending_commit()
    }

    /// Merges `group_id`'s accepted Add and, in the same call, records its Welcome as owed to
    /// `recipients` (`MlsManager::merge_pending_commit_owing_welcome`).
    #[wasm_bindgen]
    pub fn merge_pending_commit_owing_welcome(
        &mut self,
        group_id: String,
        recipients: Vec<String>,
    ) -> Result<(), JsValue> {
        self.manager
            .merge_pending_commit_owing_welcome(&group_id, recipients)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Every Welcome still owed (`MlsManager::owed_welcomes`), each as
    /// `[groupId, welcome, ratchetTree, recipients]`.
    #[wasm_bindgen]
    pub fn owed_welcomes(&self) -> js_sys::Array {
        let out = js_sys::Array::new();
        for w in self.manager.owed_welcomes() {
            let entry = js_sys::Array::new();
            entry.push(&JsValue::from_str(&w.group_id));
            entry.push(&js_sys::Uint8Array::from(&w.welcome[..]));
            entry.push(&js_sys::Uint8Array::from(&w.ratchet_tree[..]));
            let recipients = js_sys::Array::new();
            for r in &w.recipients {
                recipients.push(&JsValue::from_str(r));
            }
            entry.push(&recipients);
            out.push(&entry);
        }
        out
    }

    /// `recipient` was answered for `welcome` in `group_id` (`MlsManager::welcome_delivered`).
    #[wasm_bindgen]
    pub fn welcome_delivered(&mut self, group_id: String, recipient: String, welcome: Vec<u8>) {
        self.manager
            .welcome_delivered(&group_id, &recipient, &welcome);
    }

    /// Merges the *staged* commit (ADD or REMOVE) AFTER the server accepts it (`validateCommit`).
    /// Advances the local epoch. Counterpart of `clear_pending_commit`. [[C7]] Option A:
    /// validate-then-merge.
    #[wasm_bindgen]
    pub fn merge_pending_commit(&mut self, group_id: String) -> Result<(), JsValue> {
        self.manager
            .merge_pending_commit_for(&group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Clears the *staged* commit (ADD or REMOVE) when the server REJECTS it. The local epoch stays
    /// unchanged (no fork) and a new commit can be generated. [[C7]] Option A.
    #[wasm_bindgen]
    pub fn clear_pending_commit(&mut self, group_id: String) -> Result<(), JsValue> {
        self.manager
            .clear_pending_commit_for(&group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Export the group's current ratchet tree (TLS-serialised). For an ADD this MUST be called
    /// AFTER `merge_pending_commit` so the tree reflects the post-commit epoch the newly welcomed
    /// member joins. [[C7]]
    #[wasm_bindgen]
    pub fn export_ratchet_tree(&self, group_id: String) -> Result<Vec<u8>, JsValue> {
        self.manager
            .export_ratchet_tree_for(&group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Export a self-contained GroupInfo (ratchet tree included) for `group_id`, to be stored by the
    /// delivery service and served to an authorized member who then joins via `join_by_external_commit`.
    #[wasm_bindgen]
    pub fn export_group_info(&self, group_id: String) -> Result<Vec<u8>, JsValue> {
        self.manager
            .export_group_info(&group_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// What an external commit built on this GroupInfo would bring in - `own-leaf`,
    /// `further-device` or `no-leaf-of-user` (`MlsManager::external_join_standing`).
    #[wasm_bindgen]
    pub fn external_join_standing(&self, group_info_bytes: Vec<u8>) -> Result<String, JsValue> {
        self.manager
            .external_join_standing(&group_info_bytes)
            .map(|standing| standing.as_str().to_string())
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Every leaf identity (`userId:deviceId`) of the tree a served GroupInfo carries, in leaf order,
    /// read before any commit is built (`MlsManager::external_join_tree_identities`).
    #[wasm_bindgen]
    pub fn external_join_tree_identities(
        &self,
        group_info_bytes: Vec<u8>,
    ) -> Result<js_sys::Array, JsValue> {
        let identities = self
            .manager
            .external_join_tree_identities(&group_info_bytes)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(identities
            .into_iter()
            .map(|id| JsValue::from_str(&id))
            .collect())
    }

    /// Join a group via an external commit built from a served GroupInfo. The returned group is at
    /// the new epoch with the commit STAGED: submit the commit for server epoch validation (against
    /// the GroupInfo's base epoch), then `merge_pending_commit` on accept, or `forget_group` +
    /// retry with a fresher GroupInfo on reject (an external commit cannot be cleared). Returns
    /// [group_id: string, commit: Uint8Array].
    #[wasm_bindgen]
    pub fn join_by_external_commit(
        &mut self,
        group_info_bytes: Vec<u8>,
    ) -> Result<js_sys::Array, JsValue> {
        let (group_id, commit) = self
            .manager
            .join_by_external_commit(&group_info_bytes)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;

        let array = js_sys::Array::new();
        array.push(&JsValue::from_str(&group_id));
        array.push(&js_sys::Uint8Array::from(&commit[..]));
        Ok(array)
    }
}

/// The `[commit, group_info]` pair a staged removal hands back across the WASM boundary.
fn commit_and_base(commit: &[u8], group_info: &[u8]) -> js_sys::Array {
    let array = js_sys::Array::new();
    array.push(&js_sys::Uint8Array::from(commit));
    array.push(&js_sys::Uint8Array::from(group_info));
    array
}
