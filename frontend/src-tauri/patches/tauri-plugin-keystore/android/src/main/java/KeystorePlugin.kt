package app.tauri.keystore

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.security.keystore.KeyPermanentlyInvalidatedException
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import java.security.KeyStore
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import android.util.Base64
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.Invoke
import javax.crypto.KeyGenerator
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.core.content.ContextCompat
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val ANDROID_KEYSTORE = "AndroidKeyStore"

/// The IV the Keystore's AES-GCM ciphers generate, in bytes.
private const val GCM_IV_BYTES = 12

/// Fallback wording for the unlock prompt, used only when the caller supplies none.
/// French because that is what shipped; the localized values arrive in GetKeyBytesRequest.
private const val DEFAULT_UNLOCK_TITLE = "Déverrouiller Canari"
private const val DEFAULT_UNLOCK_SUBTITLE = "Confirme ton identité pour continuer"
private const val DEFAULT_CANCEL = "Annuler"

/// The rejection code for "the Keystore holds the alias, and no wrapped key could be read beside it"
/// - read by `keystore_bridge::unattended_read_outcome`, never by a message. Kept in step with
/// `KEY_NOT_WRAPPED` there.
private const val KEY_NOT_WRAPPED = "KEY_NOT_WRAPPED"

/// The rejection code for "the user dismissed the biometric sheet" (cancel, negative button, system
/// cancel) - read by `keystore_bridge::read_device_key`, never by a message. Kept in step with
/// `PROMPT_DISMISSED` there.
private const val PROMPT_DISMISSED = "PROMPT_DISMISSED"

/// The rejection code for "this phone cannot hold a presence-bound key": no secure lock screen, or -
/// before Android 11, where a per-use key opens to a strong biometric only - none enrolled. Read by
/// `bound_key::store_outcome`, never by a message. Kept in step with `BOUND_KEY_UNAVAILABLE` there.
private const val BOUND_KEY_UNAVAILABLE = "BOUND_KEY_UNAVAILABLE"

/// Where the PRESENCE-BOUND entries live, apart from every other alias: their own SharedPreferences
/// file and their own Keystore names, so no write of the shared path can touch one.
private const val BOUND_PREFS = "keystore_bound"

/// The Keystore name of a presence-bound entry.
private fun boundAlias(alias: String) = "bound_$alias"

@TauriPlugin
class KeystorePlugin(private val activity: Activity) : Plugin(activity) {
    /// Request/response classes for the key-bytes API.
    @InvokeArg
    class StoreKeyBytesRequest {
        lateinit var alias: String
        lateinit var keyBytes: String  // base64-encoded 32-byte key
    }

    /// Reading the key raises a BiometricPrompt, so the request also carries its text.
    ///
    /// The plugin runs in a native process with no access to the app's message catalogue, so every
    /// string comes from the caller (JS -> `initialiser_mls` -> `GetKeyBytesRequest`). Each is
    /// optional and falls back to the French literal that shipped before: a missing translation
    /// must degrade to the previous wording, never to an unlock that cannot happen.
    @InvokeArg
    class GetKeyBytesRequest {
        lateinit var alias: String
        var title: String? = null
        var subtitle: String? = null
        var cancelTitle: String? = null
        // `reason` is iOS-only (LAContext.localizedReason); Android has no field for it.
    }

    /// No prompt is raised, so unlike GetKeyBytesRequest there is no text to carry.
    @InvokeArg
    class GetKeyBytesUnattendedRequest {
        lateinit var alias: String
    }

    @InvokeArg
    class DeleteKeyBytesRequest {
        lateinit var alias: String
    }

    /// A presence-bound write raises the sheet (the key encrypts only once the user is there), so it
    /// carries the sheet's text like a read.
    @InvokeArg
    class StoreBoundKeyRequest {
        lateinit var alias: String
        lateinit var keyBytes: String  // base64-encoded 32-byte key
        var title: String? = null
        var subtitle: String? = null
        var cancelTitle: String? = null
    }

    @InvokeArg
    class GetBoundKeyRequest {
        lateinit var alias: String
        var title: String? = null
        var subtitle: String? = null
        var cancelTitle: String? = null
    }

    @InvokeArg
    class BoundKeyAliasRequest {
        lateinit var alias: String
    }

    /// Stores a raw 32-byte AES key (base64-encoded) in the Android Keystore.
    ///
    /// Encryption is performed directly (no biometric prompt) — the keystore key
    /// does not require user authentication.  This command is called during the
    /// normal PIN login flow, where the user has already authenticated via their
    /// PIN; a second biometric prompt would be disruptive.
    ///
    /// Hardware backing (key material never leaves the TEE) still protects the
    /// data at rest.
    @Command
    fun storeKeyBytes(invoke: Invoke) {
        val args = invoke.parseArgs(StoreKeyBytesRequest::class.java)
        val keyBytes = Base64.decode(args.keyBytes, Base64.DEFAULT)

        try {
            generateBiometricProtectedKeyForAlias(args.alias)
            val cipher = getEncryptionCipherForAlias(args.alias)
            val ciphertext = cipher.doFinal(keyBytes)
            val iv = cipher.iv
            storeCipherDataForAlias(args.alias, iv, ciphertext)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("storeKeyBytes failed: ${e.message}")
        }
    }

    /// Retrieves a raw 32-byte key by alias.  Triggers a biometric prompt as a
    /// UX gate — the user must prove their presence — but the underlying
    /// keystore key does NOT require user authentication cryptographically
    /// (see `generateBiometricProtectedKeyForAlias`).  Returns a JSObject
    /// with `keyBytes` (base64) or `null` if not found.
    @Command
    fun getKeyBytes(invoke: Invoke) {
        val args = invoke.parseArgs(GetKeyBytesRequest::class.java)

        val cipherData = readCipherDataForAlias(args.alias)
        if (cipherData == null) {
            val ret = JSObject()
            ret.put("keyBytes", null)
            invoke.resolve(ret)
            return
        }

        val (iv, ciphertext) = cipherData

        // AFTER onSaveInstanceState androidx.biometric's authenticate() just returns: no sheet, no
        // callback, and the invoke (hence `initialiser_mls`) would wait forever. A typed dismissal
        // instead: the key is there, the user can retry from the foreground.
        if ((activity as androidx.fragment.app.FragmentActivity).supportFragmentManager.isStateSaved) {
            val refusal = SheetRead.notInForeground()
            android.util.Log.w("KeystorePlugin", "getKeyBytes: the activity state is saved (not in the foreground) - no sheet can be raised -> PROMPT_DISMISSED")
            invoke.reject(refusal.message, refusal.code)
            return
        }
        val executor = ContextCompat.getMainExecutor(activity)
        // ONLY A TERMINAL CALLBACK ANSWERS THIS CALL (`pure/SheetRead.kt`): a finger the sensor did not
        // recognise leaves the sheet open for another try.
        val sheet = SheetRead()
        val biometricPrompt = BiometricPrompt(
            activity as androidx.fragment.app.FragmentActivity, executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(
                    result: BiometricPrompt.AuthenticationResult
                ) {
                    super.onAuthenticationSucceeded(result)
                    if (sheet.onSucceeded() != SheetRead.Step.Resolve) {
                        android.util.Log.w("KeystorePlugin", "getKeyBytes: success after the call was answered - ignored")
                        return
                    }
                    try {
                        // Cipher init + decrypt after successful biometric UX gate.
                        val cipher = getDecryptionCipherForAlias(args.alias, iv)
                        val decryptedBytes = cipher.doFinal(ciphertext)
                        // NO_WRAP, not DEFAULT: this value crosses the FFI to
                        // PluginDeviceKeyStore::retrieve_device_key, whose STANDARD base64
                        // engine rejects the trailing newline DEFAULT appends. The decode then
                        // fails, retrieve_device_key returns None, and the login reports an
                        // empty keystore immediately after a SUCCESSFUL fingerprint. Same
                        // reasoning as MlsDeviceKeyStore.retrieve on the background side;
                        // DEFAULT stays correct for the IV/CT because those never leave Kotlin.
                        val keyB64 = Base64.encodeToString(decryptedBytes, Base64.NO_WRAP)

                        val ret = JSObject()
                        ret.put("keyBytes", keyB64)
                        invoke.resolve(ret)
                    } catch (e: Exception) {
                        invoke.reject("Decryption failed: ${e.message}", SheetRead.KEY_READ_FAILED)
                    }
                }

                override fun onAuthenticationError(
                    errorCode: Int, errString: CharSequence
                ) {
                    super.onAuthenticationError(errorCode, errString)
                    // A dismissed sheet is a typed answer: the key is in the Keystore, it was not
                    // asked for. Every other error (lockout, no hardware) keeps its numeric message.
                    val step = sheet.onError(errorCode)
                    // Only a number and a fixed word reach the log (`describe` returns literals).
                    val code = errorCode
                    val kind = SheetRead.describe(step)
                    android.util.Log.i("KeystorePlugin", "getKeyBytes: sheet ended with error $code -> $kind")
                    if (step is SheetRead.Step.Reject) invoke.reject(step.message, step.code)
                }

                override fun onAuthenticationFailed() {
                    super.onAuthenticationFailed()
                    // NOT an answer: the sheet is still open and the user may try again. Rejecting here
                    // was read by Rust as an empty keystore (`keystore_empty`) and raised the PIN keypad
                    // over a sheet that then succeeded (owner's log, 2026-12-25).
                    val kind = SheetRead.describe(sheet.onFailedAttempt())
                    android.util.Log.i("KeystorePlugin", "getKeyBytes: finger not recognised - sheet stays open, $kind")
                }
            })

        val promptInfo = BiometricPrompt.PromptInfo.Builder()
            .setTitle(args.title ?: DEFAULT_UNLOCK_TITLE)
            .setSubtitle(args.subtitle ?: DEFAULT_UNLOCK_SUBTITLE)
            .setNegativeButtonText(args.cancelTitle ?: DEFAULT_CANCEL)
            .build()

        // No CryptoObject — biometric is a pure UX gate, not a crypto requirement.
        biometricPrompt.authenticate(promptInfo)
    }

    /// Retrieves a raw 32-byte key by alias WITHOUT raising a BiometricPrompt.
    ///
    /// Reached only from Rust (`initialiser_mls` with `unattendedKeyRead`), never from JS - it is
    /// not in the plugin's command ACL. It serves the "every 12h" unlock cadence: the user proved
    /// their presence with a prompted `getKeyBytes` less than 12h ago. The key itself is the same
    /// one `getKeyBytes` reads and it was never auth-bound (`setUserAuthenticationRequired(false)`,
    /// which background FCM decryption depends on), so this read opens nothing that was closed:
    /// it skips the UX gate, and the frontend decides when that is allowed.
    ///
    /// `keyBytes: null` means the key is PROVEN gone, and nothing else may answer it: the caller
    /// (`at_rest_key::read_hardware_key`) reads it as `absent`, on which a PIN the server accepts
    /// discards this phone's data. So the stored entry is classified by [storedEntryState]
    /// first, and anything it cannot prove is a rejection the caller reads as `unreadable`.
    @Command
    fun getKeyBytesUnattended(invoke: Invoke) {
        val args = invoke.parseArgs(GetKeyBytesUnattendedRequest::class.java)
        val ret = JSObject()
        val state = try {
            storedEntryState(args.alias)
        } catch (e: Exception) {
            invoke.reject("unreadable: the Android Keystore could not be asked: ${e.message}")
            return
        }
        val cipherData = when (state) {
            is StoredEntry.Gone -> {
                android.util.Log.w("KeystorePlugin", "the unattended key entry is gone: ${state.why}")
                ret.put("keyBytes", null)
                invoke.resolve(ret)
                return
            }
            is StoredEntry.Unproven -> {
                invoke.reject("unreadable: ${state.why}", KEY_NOT_WRAPPED)
                return
            }
            is StoredEntry.Present -> state
        }
        val iv = cipherData.iv
        val ciphertext = cipherData.ciphertext
        try {
            val cipher = getDecryptionCipherForAlias(args.alias, iv)
            // NO_WRAP for the same reason as getKeyBytes: the value crosses into Rust's STANDARD
            // base64 decoder, which rejects DEFAULT's trailing newline.
            ret.put("keyBytes", Base64.encodeToString(cipher.doFinal(ciphertext), Base64.NO_WRAP))
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject("Decryption failed: ${e.message}")
        }
    }

    /// Deletes a raw key by alias from both the Android Keystore and
    /// SharedPreferences. Does not error if the entry doesn't exist.
    @Command
    fun deleteKeyBytes(invoke: Invoke) {
        val args = invoke.parseArgs(DeleteKeyBytesRequest::class.java)

        try {
            // Delete the keystore entry.
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply {
                load(null)
            }
            keyStore.deleteEntry(args.alias)

            // Delete the SharedPreferences data.
            val prefs: SharedPreferences = activity.getSharedPreferences(
                "keystore_aliases", Context.MODE_PRIVATE
            )
            // commit(), like the write: a delete that answered before reaching the disk would let a
            // later write race it.
            val removed = prefs.edit()
                .remove("${args.alias}_iv")
                .remove("${args.alias}_ct")
                .commit()
            if (!removed) throw IllegalStateException("the key entry could not be removed from disk")

            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(
                "Could not delete key entry: ${e.localizedMessage}"
            )
        }
    }

    /// Lightweight existence check — reads SharedPreferences only, does NOT
    /// access the Android Keystore and does NOT trigger a BiometricPrompt.
    /// Returns `{ present: true }` when cipher data exists for the alias.
    @Command
    fun hasKeyBytes(invoke: Invoke) {
        val args = invoke.parseArgs(GetKeyBytesRequest::class.java)
        val cipherData = readCipherDataForAlias(args.alias)
        val ret = JSObject()
        ret.put("present", cipherData != null)
        invoke.resolve(ret)
    }

    // --- Alias-aware keystore utilities ---

    /// Generates an AES-256 key for the given alias in AndroidKeyStore.
    /// No-op if the alias already exists.
    ///
    /// The key does NOT require user authentication — encryption (storeKeyBytes)
    /// must work silently during PIN login without a biometric prompt.  Hardware
    /// backing (key material never leaves the TEE) still protects the key at rest.
    /// Biometric authentication is handled at the UX level by getKeyBytes.
    private fun generateBiometricProtectedKeyForAlias(alias: String) {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply {
            load(null)
        }
        if (keyStore.containsAlias(alias)) return

        val keyGenerator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE
        )
        val builder = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setUserAuthenticationRequired(false)

        keyGenerator.init(builder.build())
        keyGenerator.generateKey()
    }

    /// Returns an encryption cipher initialised with the keystore key for
    /// the given alias.
    private fun getEncryptionCipherForAlias(alias: String): Cipher {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply {
            load(null)
        }
        val secretKey = keyStore.getKey(alias, null) as SecretKey
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey)
        return cipher
    }

    /// Returns a decryption cipher initialised with IV and the keystore key
    /// for the given alias.
    private fun getDecryptionCipherForAlias(alias: String, iv: ByteArray): Cipher {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply {
            load(null)
        }
        val secretKey = keyStore.getKey(alias, null) as SecretKey
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val spec = GCMParameterSpec(128, iv)
        cipher.init(Cipher.DECRYPT_MODE, secretKey, spec)
        return cipher
    }

    /// Stores IV + ciphertext in SharedPreferences namespaced by alias, DURABLY.
    ///
    /// `commit()`, never `apply()`: `apply()` answers before the file is written, and a key change
    /// moves rows as soon as this resolves - a kill in between left rows under a key the disk never
    /// held. The Rust bridge then reads the entry back before it counts the write
    /// (`PluginDeviceKeyStore::store_guarded`).
    private fun storeCipherDataForAlias(
        alias: String, iv: ByteArray, ct: ByteArray
    ) {
        val prefs: SharedPreferences = activity.getSharedPreferences(
            "keystore_aliases", Context.MODE_PRIVATE
        )
        val written = prefs.edit()
            .putString("${alias}_iv", Base64.encodeToString(iv, Base64.DEFAULT))
            .putString("${alias}_ct", Base64.encodeToString(ct, Base64.DEFAULT))
            .commit()
        if (!written) throw IllegalStateException("the key entry could not be written to disk")
    }

    /// What this alias's stored entry is, told from TWO facts: the wrapped key in SharedPreferences
    /// and the wrapping key in the Android Keystore. The wrapped key opens only under the wrapping
    /// key, so the entry is GONE when the Keystore holds no such alias - with or without the
    /// SharedPreferences half. That covers a data transfer or a restore onto another phone: the app's
    /// files (SharedPreferences included) travel, the Keystore never does.
    ///
    /// The other half alone proves nothing: a SharedPreferences file that cannot be parsed loads as
    /// an EMPTY map, so "no wrapped key" while the Keystore still holds the alias is `Unproven` - a
    /// TYPED rejection ([KEY_NOT_WRAPPED]). It is also what a crash, a kill or a full disk leaves
    /// between `storeKeyBytes`'s alias creation and its SharedPreferences commit, so the Rust side
    /// reads it as "the entry does not hold its key" for a WRITER (a migrating marker reverted, a
    /// re-key started over) and as unreadable for the hardware-held READ (never a restart).
    private fun storedEntryState(alias: String): StoredEntry {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val aliasPresent = keyStore.containsAlias(alias)
        val cipherData = readCipherDataForAlias(alias)
        return when {
            !aliasPresent && cipherData == null -> StoredEntry.Gone("no wrapped key, no Keystore alias")
            !aliasPresent -> StoredEntry.Gone("a wrapped key whose Keystore alias is gone (transferred or restored data)")
            cipherData == null -> StoredEntry.Unproven("the Keystore holds the alias but no wrapped key could be read")
            else -> StoredEntry.Present(cipherData.first, cipherData.second)
        }
    }

    /// The three answers of [storedEntryState].
    private sealed class StoredEntry {
        class Present(val iv: ByteArray, val ciphertext: ByteArray) : StoredEntry()
        class Gone(val why: String) : StoredEntry()
        class Unproven(val why: String) : StoredEntry()
    }

    /// Reads IV + ciphertext from SharedPreferences for the given alias.
    /// Returns null if neither IV nor ciphertext is found.
    private fun readCipherDataForAlias(
        alias: String
    ): Pair<ByteArray, ByteArray>? {
        val prefs: SharedPreferences = activity.getSharedPreferences(
            "keystore_aliases", Context.MODE_PRIVATE
        )
        val ivEncoded: String? = prefs.getString("${alias}_iv", null)
        val ctEncoded: String? = prefs.getString("${alias}_ct", null)
        if (ivEncoded == null || ctEncoded == null) {
            return null
        }
        val iv = Base64.decode(ivEncoded, Base64.DEFAULT)
        val ciphertext = Base64.decode(ctEncoded, Base64.DEFAULT)
        return Pair(iv, ciphertext)
    }

    // --- PRESENCE-BOUND ENTRIES (the referents' VSS key) --------------------------------------------
    //
    // Reached only from Rust (`bound_key.rs`), never from JS: not in the plugin's command ACL. The
    // wrapping key is made with `setUserAuthenticationRequired(true)`, valid for ONE operation, and used
    // through a `CryptoObject`: the Keystore itself refuses to encrypt or decrypt until the user has
    // passed the sheet, so a copy of the app's files and a phone unlocked once since boot open nothing.
    // There is no unattended read of these entries, by construction.

    /// Writes a 32-byte key under a FRESH presence-bound wrapping key, behind the sheet. A dismissed
    /// sheet is [PROMPT_DISMISSED]; a phone that cannot hold such a key is [BOUND_KEY_UNAVAILABLE].
    @Command
    fun storeBoundKey(invoke: Invoke) {
        val args = invoke.parseArgs(StoreBoundKeyRequest::class.java)
        val keyBytes = Base64.decode(args.keyBytes, Base64.DEFAULT)
        val why = boundKeyUnavailable()
        if (why != null) {
            android.util.Log.w("KeystorePlugin", "no presence-bound key on this phone: $why")
            invoke.reject("unavailable: $why", BOUND_KEY_UNAVAILABLE)
            return
        }
        val cipher = try {
            deleteBoundEntry(args.alias)
            generateBoundKey(args.alias)
            Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, boundKey(args.alias)) }
        } catch (e: Exception) {
            android.util.Log.e("KeystorePlugin", "storeBoundKey failed before the sheet: ${e.javaClass.simpleName}")
            invoke.reject("storeBoundKey failed: ${e.message}")
            return
        }
        authenticateWith(cipher, args.title, args.subtitle, args.cancelTitle, invoke) { authorised ->
            val ciphertext = authorised.doFinal(keyBytes)
            storeBoundData(args.alias, authorised.iv, ciphertext)
            invoke.resolve()
        }
    }

    /// Reads a presence-bound key behind the sheet. `keyBytes: null` means PROVEN gone: no Keystore
    /// name (a restore or a transfer: the Keystore never travels), or a key the Keystore invalidated
    /// for good (the secure lock screen was removed). A name with no wrapped key beside it is
    /// [KEY_NOT_WRAPPED]; a dismissed sheet [PROMPT_DISMISSED]; anything else a plain rejection, which
    /// the caller reads as unreadable - never as gone.
    @Command
    fun getBoundKey(invoke: Invoke) {
        val args = invoke.parseArgs(GetBoundKeyRequest::class.java)
        val state = try {
            boundEntryState(args.alias)
        } catch (e: Exception) {
            invoke.reject("unreadable: the Android Keystore could not be asked: ${e.message}")
            return
        }
        val present = when (state) {
            is StoredEntry.Gone -> {
                android.util.Log.w("KeystorePlugin", "the bound key entry is gone: ${state.why}")
                invoke.resolve(JSObject().apply { put("keyBytes", null) })
                return
            }
            is StoredEntry.Unproven -> {
                invoke.reject("unreadable: ${state.why}", KEY_NOT_WRAPPED)
                return
            }
            is StoredEntry.Present -> state
        }
        val cipher = try {
            Cipher.getInstance("AES/GCM/NoPadding").apply {
                init(Cipher.DECRYPT_MODE, boundKey(args.alias), GCMParameterSpec(128, present.iv))
            }
        } catch (e: KeyPermanentlyInvalidatedException) {
            android.util.Log.w("KeystorePlugin", "the bound key was invalidated by the Keystore")
            invoke.resolve(JSObject().apply { put("keyBytes", null) })
            return
        } catch (e: Exception) {
            invoke.reject("unreadable: ${e.message}")
            return
        }
        // The key is there and valid; a phone that can raise no sheet it opens to (Android 10 and
        // older with every fingerprint removed) says so, rather than "try again" for ever.
        val why = boundKeyUnavailable()
        if (why != null) {
            android.util.Log.w("KeystorePlugin", "the bound key cannot be opened on this phone now: $why")
            invoke.reject("unavailable: $why", BOUND_KEY_UNAVAILABLE)
            return
        }
        authenticateWith(cipher, args.title, args.subtitle, args.cancelTitle, invoke) { authorised ->
            // NO_WRAP: the value crosses into Rust's STANDARD base64 decoder (see getKeyBytes).
            val key = Base64.encodeToString(authorised.doFinal(present.ciphertext), Base64.NO_WRAP)
            invoke.resolve(JSObject().apply { put("keyBytes", key) })
        }
    }

    /// Whether a presence-bound entry is there, WITHOUT the sheet and without reading it: `present`
    /// from the two facts [boundEntryState] reads, [KEY_NOT_WRAPPED] for a name with no wrapped key.
    @Command
    fun probeBoundKey(invoke: Invoke) {
        val args = invoke.parseArgs(BoundKeyAliasRequest::class.java)
        val state = try {
            boundEntryState(args.alias)
        } catch (e: Exception) {
            invoke.reject("unreadable: the Android Keystore could not be asked: ${e.message}")
            return
        }
        when (state) {
            is StoredEntry.Present -> invoke.resolve(JSObject().apply { put("present", true) })
            is StoredEntry.Gone -> invoke.resolve(JSObject().apply { put("present", false) })
            is StoredEntry.Unproven -> invoke.reject("unreadable: ${state.why}", KEY_NOT_WRAPPED)
        }
    }

    /// Deletes a presence-bound entry, both halves. Nothing there is no error.
    @Command
    fun deleteBoundKey(invoke: Invoke) {
        val args = invoke.parseArgs(BoundKeyAliasRequest::class.java)
        try {
            deleteBoundEntry(args.alias)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Could not delete the bound key entry: ${e.localizedMessage}")
        }
    }

    /// Why this phone cannot hold or open a presence-bound key, or null when it can. Read from the
    /// FACTS, never learned from a refused key generation: a secure lock screen, and an authenticator
    /// the key can open to - a strong biometric or the device credential from Android 11, a strong
    /// biometric alone before it (a per-use key takes no device credential there). ONLY the PERMANENT
    /// causes count: a sensor busy or not ready (`BIOMETRIC_ERROR_HW_UNAVAILABLE`, a status unknown) is
    /// no reason to tell the user to set a lock screen - the sheet then answers, and that is "try again".
    private fun boundKeyUnavailable(): String? {
        val keyguard = activity.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        if (!keyguard.isDeviceSecure) return "no secure lock screen"
        val answer = BiometricManager.from(activity).canAuthenticate(boundAuthenticators())
        return when (answer) {
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED,
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE,
            BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED -> "no authenticator (code $answer)"
            else -> null
        }
    }

    /// The authenticators a presence-bound key opens to on this Android version (see above).
    private fun boundAuthenticators(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL
        } else {
            BiometricManager.Authenticators.BIOMETRIC_STRONG
        }

    /// A fresh AES-256 wrapping key, bound to the user's presence for ONE operation. Not invalidated by
    /// a new fingerprint: the device credential opens it anyway from Android 11, so that would cost a
    /// referent their key and protect nothing.
    private fun generateBoundKey(alias: String) {
        val builder = KeyGenParameterSpec.Builder(
            boundAlias(alias),
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            builder.setUserAuthenticationParameters(
                0,
                KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL
            )
        } else {
            @Suppress("DEPRECATION")
            builder.setUserAuthenticationValidityDurationSeconds(-1)
        }
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE).apply {
            init(builder.build())
            generateKey()
        }
    }

    private fun boundKey(alias: String): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return keyStore.getKey(boundAlias(alias), null) as SecretKey
    }

    /// Raises the sheet over `cipher`, and hands the AUTHORISED cipher to `then` once the user passed
    /// it. One finger not recognised is no answer: the sheet stays open for another try. A sheet the
    /// user closed is [PROMPT_DISMISSED]; a phone with no authenticator the key opens to
    /// [BOUND_KEY_UNAVAILABLE]; every other end (a lockout) a rejection with its number.
    private fun authenticateWith(
        cipher: Cipher,
        title: String?,
        subtitle: String?,
        cancelTitle: String?,
        invoke: Invoke,
        then: (Cipher) -> Unit
    ) {
        // Same hang as `getKeyBytes`: no sheet and no callback once the state is saved.
        if ((activity as androidx.fragment.app.FragmentActivity).supportFragmentManager.isStateSaved) {
            val refusal = SheetRead.notInForeground()
            android.util.Log.w("KeystorePlugin", "bound key sheet: the activity state is saved (not in the foreground) -> PROMPT_DISMISSED")
            invoke.reject(refusal.message, refusal.code)
            return
        }
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                super.onAuthenticationSucceeded(result)
                val authorised = result.cryptoObject?.cipher
                if (authorised == null) {
                    invoke.reject("the sheet answered without its cipher")
                    return
                }
                try {
                    then(authorised)
                } catch (e: Exception) {
                    invoke.reject("the bound key operation failed: ${e.message}")
                }
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                super.onAuthenticationError(errorCode, errString)
                val code = errorCode
                if (errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
                    errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
                    errorCode == BiometricPrompt.ERROR_CANCELED
                ) {
                    invoke.reject("Authentication dismissed: $errorCode", PROMPT_DISMISSED)
                } else if (errorCode == BiometricPrompt.ERROR_NO_BIOMETRICS ||
                    errorCode == BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL ||
                    errorCode == BiometricPrompt.ERROR_HW_NOT_PRESENT
                ) {
                    android.util.Log.w("KeystorePlugin", "no authenticator the bound key opens to: $code")
                    invoke.reject("unavailable: authenticator $errorCode", BOUND_KEY_UNAVAILABLE)
                } else {
                    android.util.Log.w("KeystorePlugin", "the bound key sheet ended: $code")
                    invoke.reject("Authentication error: $errorCode")
                }
            }
        }
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title ?: DEFAULT_UNLOCK_TITLE)
            .setSubtitle(subtitle ?: DEFAULT_UNLOCK_SUBTITLE)
            .setAllowedAuthenticators(boundAuthenticators())
        // The device credential brings its own way out; a negative button is refused beside it.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            info.setNegativeButtonText(cancelTitle ?: DEFAULT_CANCEL)
        }
        BiometricPrompt(
            activity as androidx.fragment.app.FragmentActivity,
            ContextCompat.getMainExecutor(activity),
            callback
        ).authenticate(info.build(), BiometricPrompt.CryptoObject(cipher))
    }

    /// IV and ciphertext in ONE value (`iv || ct`), committed DURABLY: half an entry cannot exist.
    private fun storeBoundData(alias: String, iv: ByteArray, ct: ByteArray) {
        val written = boundPrefs().edit()
            .putString(alias, Base64.encodeToString(iv + ct, Base64.NO_WRAP))
            .commit()
        if (!written) throw IllegalStateException("the bound key entry could not be written to disk")
    }

    /// What a presence-bound entry is, from the same two facts as [storedEntryState]: the wrapped key
    /// in [BOUND_PREFS] and the wrapping key under [boundAlias]. The IV is the first 12 bytes.
    private fun boundEntryState(alias: String): StoredEntry {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val aliasPresent = keyStore.containsAlias(boundAlias(alias))
        val packed = boundPrefs().getString(alias, null)?.let { Base64.decode(it, Base64.NO_WRAP) }
        return when {
            !aliasPresent -> StoredEntry.Gone(
                if (packed == null) "no wrapped key, no Keystore alias" else "a wrapped key whose Keystore alias is gone"
            )
            packed == null || packed.size <= GCM_IV_BYTES ->
                StoredEntry.Unproven("the Keystore holds the bound alias but no wrapped key could be read")
            else -> StoredEntry.Present(packed.copyOfRange(0, GCM_IV_BYTES), packed.copyOfRange(GCM_IV_BYTES, packed.size))
        }
    }

    /// Both halves of a presence-bound entry, the Keystore name first. `commit()`: a delete that
    /// answered before reaching the disk would let the next write race it.
    private fun deleteBoundEntry(alias: String) {
        KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }.deleteEntry(boundAlias(alias))
        val removed = boundPrefs().edit().remove(alias).commit()
        if (!removed) throw IllegalStateException("the bound key entry could not be removed from disk")
    }

    private fun boundPrefs(): SharedPreferences =
        activity.getSharedPreferences(BOUND_PREFS, Context.MODE_PRIVATE)
}
