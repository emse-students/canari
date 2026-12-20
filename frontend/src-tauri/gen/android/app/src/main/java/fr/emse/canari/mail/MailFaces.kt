package fr.emse.canari.mail

import org.json.JSONException
import org.json.JSONObject

/**
 * THE NEW-MAIL NOTICE'S FACE, WITH NOTHING FROM ANDROID IN IT (D13,
 * docs/wiki/mail-client.md#the-new-mail-notice-draws-the-senders-face-on-android-2026-12-20), so
 * `android-tests` runs it on a JVM (`MailFacesTest`).
 *
 * The native watcher posts a notice with no page alive, so a face can come from ONE place only: the
 * sealed address-to-member map the page wrote from answers its Mail screen already held
 * (`commands/mail_faces.rs`, read through [fr.emse.canari.MailFaces]), and the face file the page
 * mirrored when it drew that member ([fr.emse.canari.AvatarIcon.fromMirror]). Nothing here, and
 * nothing it calls, makes a network request.
 */

/** Why a notice has no face. Said at debug, once per reason per process ([FaceMissLog]). */
enum class FaceMiss {
    /** No member is known for the sender: the map holds none, or the notice names no address. */
    UNKNOWN_SENDER,

    /** A member is known, but their face file is not mirrored (or cannot be decoded). */
    NO_FILE,
}

/**
 * Says whether a miss is the FIRST of its reason in this process: the log line is written then and
 * never again - a mailbox of strangers would otherwise log once per mail, a line its reader learns
 * to skip. A reason is a kind of notice (an unknown sender, a member without a file), not a person.
 */
class FaceMissLog {
    private val said = mutableSetOf<FaceMiss>()

    /** `true` the first time [miss] is reported, `false` after. */
    @Synchronized
    fun first(miss: FaceMiss): Boolean = said.add(miss)
}

/**
 * Whether [id] may name a face file: the account allowlist (`is_wipeable_account_id` in Rust), so
 * an id from the page's `notify` op or from the sealed map never carries a path.
 */
fun isFaceMemberId(id: String): Boolean =
    id.isNotEmpty() && id.length <= 255 && id.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it in "_-.@" }

/** The member id of a notice as the page sent it: [id] when it is an allowed one, else `null`. */
fun faceMemberIdOrNull(id: String?): String? = id?.takeIf { isFaceMemberId(it) }

/** The file of [userId]'s sealed map in `mail_watch/`, or `null` for an id outside the allowlist. Rust writes the same name. */
fun nativeFacesFileName(userId: String): String? =
    if (isFaceMemberId(userId)) "mail_faces_$userId.bin" else null

/** The account a `mail_faces_<id>.bin` file name is for, or `null` for any other name. */
fun nativeFacesUserOf(fileName: String): String? {
    if (!fileName.startsWith("mail_faces_") || !fileName.endsWith(".bin")) return null
    val id = fileName.removePrefix("mail_faces_").removeSuffix(".bin")
    return id.takeIf { isFaceMemberId(it) }
}

/** The distinct, non-blank sender addresses of [items], in the order first met: what the map is asked about. */
fun faceAddressesOf(items: List<NativeInboxItem>): List<String> =
    items.mapNotNull { it.senderAddress?.trim()?.takeIf { a -> a.isNotEmpty() } }.distinct()

/** The JSON array Rust's `nativeMailFacesOf` takes. Built with [org.json.JSONArray], so nothing is spliced in. */
fun faceAddressesJson(addresses: List<String>): String = org.json.JSONArray(addresses).toString()

/**
 * Rust's answer, `{"<address>": "<member id>"}`, as a map: an entry whose id is not allowed is dropped
 * (said by the caller through the count), a body that is not a JSON object is an EMPTY map - the caller
 * has already logged the absence in Rust, and a face is never worth failing a notice for.
 */
fun parseFaces(json: String): Map<String, String> {
    val o = try {
        JSONObject(json)
    } catch (_: JSONException) {
        return emptyMap()
    }
    val out = linkedMapOf<String, String>()
    for (address in o.keys()) {
        val member = faceMemberIdOrNull(o.optString(address, ""))
        if (member != null) out[address] = member
    }
    return out
}

/** The member id of [senderAddress] in [faces] (keyed by the address as asked), or `null`. */
fun faceMemberOf(senderAddress: String?, faces: Map<String, String>): String? {
    val a = senderAddress?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return faces[a]
}
