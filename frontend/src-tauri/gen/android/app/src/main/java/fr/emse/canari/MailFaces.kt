package fr.emse.canari

import android.content.Context
import android.util.Log
import fr.emse.canari.mail.faceAddressesJson
import fr.emse.canari.mail.parseFaces

/**
 * THE NATIVE WATCHER'S WAY TO A SENDER'S CANARI FACE: the sealed address-to-member map the page wrote
 * (`commands/mail_faces.rs`), opened by Rust under the install's native cache key. NO NETWORK: a face
 * is not worth a request with no page alive (owner, 2026-12-20). The pure half is
 * `fr.emse.canari.mail.MailFaces.kt`.
 */
object MailFaces {
    private const val TAG = "MailFaces"

    /**
     * The members behind [addresses] (a JSON array) in [userId]'s map under `mail_watch/`, as a JSON
     * object `{address: memberId}`; `{}` for every absence, said by Rust. [cacheKeyB64] is the
     * install's native cache key (empty: nothing sealed is read). See `lib.rs`.
     */
    private external fun nativeMailFacesOf(dataDir: String, userId: String, addressesJson: String, cacheKeyB64: String): String

    /**
     * The member id of each of [addresses] the map knows, keyed by the address as given. Empty when
     * none is known, the map is missing, or the native library lacks the symbol (an
     * `UnsatisfiedLinkError` is an Error, which `catch (e: Exception)` would let through to crash the
     * watcher's run) - said, because a face is never worth failing a notice for.
     */
    fun memberIdsOf(context: Context, userId: String, addresses: List<String>): Map<String, String> {
        if (addresses.isEmpty()) return emptyMap()
        Log.d(TAG, "memberIdsOf: ${addresses.size} address(es)") // log-safe: a count
        return try {
            val answer = nativeMailFacesOf(
                MlsContextLoader.tauriDataDir(context).absolutePath,
                userId,
                faceAddressesJson(addresses),
                NativeCacheKey.retrieve(context),
            )
            parseFaces(answer) ?: run {
                Log.e(TAG, "memberIdsOf: Rust answered something that is not a JSON object - no faces")
                emptyMap()
            }
        } catch (e: Throwable) {
            Log.e(TAG, "memberIdsOf: the map was not read (${e.javaClass.simpleName}) - no faces") // log-safe: a class name
            emptyMap()
        }
    }

    /**
     * Rust's erasure (`erase_answer`): the ONE deleter, under the same lock as the page's writes, so a
     * write in flight can never bring a map back after it. [userId] empty erases every account's.
     * Answers how many files went, `-1` when it failed (said by Rust).
     */
    private external fun nativeMailFacesErase(dataDir: String, userId: String): Int

    /**
     * Erases [userId]'s map, or EVERY account's when [userId] is `null` (the forget that does not know
     * the leaving account). Goes through Rust, never deletes here: if the native library lacks the
     * symbol this says so and deletes NOTHING outside the lock. Returns how many files went (`-1`
     * when it could not). Called by [MailWatchVault.eraseFaces] on the ops thread.
     */
    fun erase(context: Context, userId: String?): Int {
        Log.d(TAG, "erase: ${if (userId == null) "every account" else "one account"}'s faces map")
        return try {
            val n = nativeMailFacesErase(MlsContextLoader.tauriDataDir(context).absolutePath, userId ?: "")
            if (n < 0) Log.e(TAG, "erase: Rust could not erase the faces map")
            n
        } catch (e: Throwable) {
            Log.e(TAG, "erase: the faces map was NOT erased, the native link is missing (${e.javaClass.simpleName})") // log-safe: a class name
            -1
        }
    }
}
