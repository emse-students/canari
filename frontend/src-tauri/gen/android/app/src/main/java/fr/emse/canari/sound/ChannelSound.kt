package fr.emse.canari.sound

/**
 * The notification channels' sounds, with no Android import (compiled by `android-tests` too).
 *
 * WHY THIS EXISTS (2026-12-09, measured on the Mi 9T): a channel stores its sound as a URI, and the
 * `android.resource://<pkg>/<NUMERIC id>` form freezes the id the raw resource had on the day the channel was
 * created. Every build that adds a resource TYPE (mail notifications added `plurals`) renumbers `raw`,
 * and the frozen id then names something else or nothing: Android plays the default sound. Android
 * never lets an app change an existing channel's sound, so the ONLY safe form is by NAME,
 * `android.resource://<pkg>/raw/<name>`, which no build renumbers. Every channel URI is built HERE.
 */
object ChannelSound {
    /** The bundled `res/raw` files, by name (the files are rendered by `tools/notification-sounds`). */
    const val RAW_MESSAGE = "canari_gazouillis_message"
    const val RAW_MENTION = "canari_gazouillis_mention"
    const val RAW_REACTION = "canari_gazouillis_reaction"
    const val RAW_RING = "canari_ring"
    const val RAW_MAIL = "canari_gazouillis_mail"
    const val RAW_COMMENT = "canari_gazouillis_comment"
    const val RAW_CONFIRM = "canari_gazouillis_confirm"
    const val RAW_POST = "canari_gazouillis_post"
    const val RAW_SOCIAL = "canari_gazouillis_social"
    const val RAW_DEVICE = "canari_gazouillis_device"
    const val RAW_SYNC = "canari_gazouillis_sync"

    /** A system default URI (`content://settings/system/notification_sound`, `.../ringtone`). */
    private const val SYSTEM_DEFAULT_PREFIX = "content://settings/system/"

    /** The channel sound URI of the bundled raw file [rawName], BY NAME, never by numeric id. */
    fun uri(packageName: String, rawName: String): String = "android.resource://$packageName/raw/$rawName"

    /** Whether [uri] is a resource URI of this app (by name or by a stale numeric id). */
    fun isOwnResource(uri: String?, packageName: String): Boolean =
        uri != null && uri.startsWith("android.resource://$packageName/")

    /** What a new channel does with the sound of the channel it replaces. */
    enum class Carry {
        /** The house sound: the old channel had none of the user's, only our own (stale) resource or the system default. */
        OURS,

        /** The user set the old channel to None: it stays silent. */
        SILENT,

        /** The user picked a sound of their own: it is carried over, never overridden. */
        CUSTOM,
    }

    /**
     * What to do with the sound of an old channel: [hasOld] false is a fresh channel ([Carry.OURS]); a null
     * [oldUri] on an old channel is the user's None; our own resource URI (stale numeric id included) and
     * the system default are NOT a choice of the user's - the first is what the app wrote, the second
     * is what Android substitutes when that frozen id no longer resolves - so they become the house sound.
     */
    fun carry(hasOld: Boolean, oldUri: String?, packageName: String): Carry = when {
        !hasOld -> Carry.OURS
        oldUri == null -> Carry.SILENT
        isOwnResource(oldUri, packageName) || oldUri.startsWith(SYSTEM_DEFAULT_PREFIX) -> Carry.OURS
        else -> Carry.CUSTOM
    }

    /**
     * The importance of a replacing channel: the user's own when they changed it on [oldImportance]
     * ([userSetImportance] from `hasUserSetImportance()`, null where the platform cannot say - then
     * anything but [defaultImportance] is read as the user's), else [defaultImportance].
     */
    fun carriedImportance(defaultImportance: Int, oldImportance: Int?, userSetImportance: Boolean?): Int {
        if (oldImportance == null) return defaultImportance
        val usersChoice = userSetImportance ?: (oldImportance != defaultImportance)
        return if (usersChoice) oldImportance else defaultImportance
    }

    /** The verdict of the startup check of one channel's stored sound. */
    enum class Audit {
        /** Our raw resource, by name. */
        OK,

        /** The user's None. */
        USER_SILENT,

        /** A sound the user picked. */
        USER_CUSTOM,

        /** One of our resource URIs that is NOT the expected by-name one (a numeric id): the defect this file exists for. */
        STALE_OWN,

        /** The system default: what a frozen id that no longer resolves plays. */
        SYSTEM_DEFAULT,
    }

    /** Reads [storedUri], a channel's sound, against the file [expectedRaw] it must name. */
    fun audit(storedUri: String?, packageName: String, expectedRaw: String): Audit = when {
        storedUri == null -> Audit.USER_SILENT
        storedUri == uri(packageName, expectedRaw) -> Audit.OK
        isOwnResource(storedUri, packageName) -> Audit.STALE_OWN
        storedUri.startsWith(SYSTEM_DEFAULT_PREFIX) -> Audit.SYSTEM_DEFAULT
        else -> Audit.USER_CUSTOM
    }
}
