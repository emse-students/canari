package fr.emse.canari

import android.content.Context
import android.util.Log
import fr.emse.canari.mail.faceAddressesJson
import fr.emse.canari.mail.nativeFacesUserOf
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
            parseFaces(
                nativeMailFacesOf(
                    MlsContextLoader.tauriDataDir(context).absolutePath,
                    userId,
                    faceAddressesJson(addresses),
                    NativeCacheKey.retrieve(context),
                )
            )
        } catch (e: Throwable) {
            Log.e(TAG, "memberIdsOf: the map was not read (${e.javaClass.simpleName}) - no faces") // log-safe: a class name
            emptyMap()
        }
    }

    /**
     * Erases [userId]'s map, or EVERY account's when [userId] is `null` (the forget that does not know
     * the leaving account), and a write in flight. Rust's `erase_faces_of` removes the same names.
     * Called by [MailWatchVault.eraseFaces] on the ops thread. Returns how many files went.
     */
    fun erase(dir: java.io.File, userId: String?): Int {
        var removed = 0
        for (f in dir.listFiles().orEmpty()) {
            val name = f.name.removeSuffix(".tmp")
            val owner = nativeFacesUserOf(name) ?: continue
            if (userId != null && owner != userId) continue
            if (f.delete()) removed++ else Log.e(TAG, "a faces map file was NOT erased")
        }
        if (removed > 0) Log.i(TAG, "erased $removed faces map file(s)") // log-safe: a count
        return removed
    }
}
