package fr.emse.canari

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.net.Uri
import android.util.Log
import fr.emse.canari.sound.ChannelSound
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The Android half of [ChannelSound]: sets a replacing channel's sound, vibration, lock-screen and
 * badge from the channel it replaces, and checks at startup what every channel really stores.
 * Every sound URI of every channel goes through [ChannelSound.uri] (by name, never the numeric resource id).
 */
internal object ChannelSoundAndroid {
    private const val TAG = "ChannelSound"
    private val audited = AtomicBoolean(false)

    /** The first existing channel among [ids] (newest first), or null. */
    fun oldChannel(manager: NotificationManager, ids: List<String>): NotificationChannel? =
        ids.firstNotNullOfOrNull { manager.getNotificationChannel(it) }

    /** The importance for a channel replacing [old]: the user's if they changed it, else [default]. */
    fun importance(default: Int, old: NotificationChannel?): Int {
        val userSet = if (old != null && android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) old.hasUserSetImportance() else null
        return ChannelSound.carriedImportance(default, old?.importance, userSet)
    }

    /** Sets [channel]'s sound from [old]'s (see [ChannelSound.carry]) and, when [old] exists, its vibration, lock-screen and badge. */
    fun apply(channel: NotificationChannel, context: Context, old: NotificationChannel?, rawName: String, houseAttrs: AudioAttributes) {
        val carry = ChannelSound.carry(old != null, old?.sound?.toString(), context.packageName)
        Log.i(TAG, "apply: ${channel.id} carry=$carry from=${old?.id} raw=$rawName") // log-safe: channel ids, an enum name and a bundled file name
        when (carry) {
            ChannelSound.Carry.OURS -> channel.setSound(Uri.parse(ChannelSound.uri(context.packageName, rawName)), houseAttrs)
            ChannelSound.Carry.SILENT -> channel.setSound(null, null)
            ChannelSound.Carry.CUSTOM -> channel.setSound(old?.sound, old?.audioAttributes ?: houseAttrs)
        }
        if (old != null) {
            channel.enableVibration(old.shouldVibrate())
            channel.lockscreenVisibility = old.lockscreenVisibility
            channel.setShowBadge(old.canShowBadge())
        }
    }

    /**
     * Once per process: reads each channel's stored sound and WARNS `[CHANNEL_SOUND]` when it is not our
     * raw resource by name (a stale numeric id, or the system default a dead one falls back to). It never
     * re-creates anything: Android cannot change a sound, so this is the accusation that makes the next
     * needed migration visible in a log instead of in an ear.
     */
    fun auditOnce(context: Context, manager: NotificationManager, expected: Map<String, String>) {
        if (!audited.compareAndSet(false, true)) return
        for ((id, raw) in expected) {
            val channel = manager.getNotificationChannel(id)
            if (channel == null) {
                Log.d(TAG, "auditOnce: $id absent")
                continue
            }
            val verdict = ChannelSound.audit(channel.sound?.toString(), context.packageName, raw)
            val resolves = context.resources.getIdentifier(raw, "raw", context.packageName) != 0
            val line = "auditOnce: $id verdict=$verdict expected=raw/$raw resolves=$resolves" // log-safe: channel ids and enum names
            if (verdict == ChannelSound.Audit.STALE_OWN || verdict == ChannelSound.Audit.SYSTEM_DEFAULT || !resolves) {
                Log.w(TAG, "[CHANNEL_SOUND] $line")
            } else {
                Log.i(TAG, line)
            }
        }
    }
}
