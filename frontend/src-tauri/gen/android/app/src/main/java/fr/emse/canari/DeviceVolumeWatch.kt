package fr.emse.canari

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.util.Log
import android.webkit.WebView
import fr.emse.canari.volume.DeviceVolume

/**
 * TELLS THE PAGE THE PHONE'S MEDIA VOLUME (owner, 2026-11-09): a WebView cannot read it, and the
 * video speaker shows a struck glyph at volume 0 (`videoSound.effectiveMuted`). THE PAGE PULLS the
 * current value when it attaches (`canariAudio.pullMediaVolume()` answers with [tell], and [read] is the one reader), so the order of the shell
 * and the page never matters; this watch only PUSHES CHANGES, between `onResume` and `onPause`, from
 * the system's volume-changed broadcast, and re-tells once at each resume for a change made while away.
 */
class DeviceVolumeWatch(private val context: Context, private val webView: () -> WebView?) {
    private var receiver: BroadcastReceiver? = null

    /** Whether the last volume told to the page was 0: the log line is written at a crossing only. */
    private var lastWasSilent: Boolean? = null

    /** Registers the listener (once). */
    fun start() {
        if (receiver != null) return
        Log.d(TAG, "start: watching the media volume")
        val registered = object : BroadcastReceiver() {
            override fun onReceive(c: Context?, intent: Intent?) {
                if (intent?.getIntExtra(EXTRA_STREAM_TYPE, -1) != AudioManager.STREAM_MUSIC) return
                tell()
            }
        }
        try {
            // Not exported: a system broadcast, never for another app to fire.
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                context.registerReceiver(registered, IntentFilter(ACTION), Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("UnspecifiedRegisterReceiverFlag")
                context.registerReceiver(registered, IntentFilter(ACTION))
            }
            receiver = registered
        } catch (e: Exception) {
            Log.w(TAG, "start: the volume listener was not registered, the page keeps its last value: ${e.javaClass.simpleName}")
            return
        }
        // A change made while the app was away: told if a page is there, else the page's pull covers it.
        tell()
    }

    /** Removes the listener; harmless when it was never started. */
    fun stop() {
        val registered = receiver ?: return
        receiver = null
        try {
            context.unregisterReceiver(registered)
            Log.d(TAG, "stop: no longer watching the media volume")
        } catch (e: Exception) {
            Log.w(TAG, "stop: the volume listener was already gone: ${e.javaClass.simpleName}")
        }
    }

    fun tell() {
        val view = webView()
        if (view == null) {
            Log.d(TAG, "tell: no page is attached, nothing sent")
            return
        }
        val fraction = read(context)
        if (fraction == null) {
            Log.w(TAG, "tell: the music volume could not be read, nothing sent")
            return
        }
        val silent = fraction == 0.0
        if (silent != lastWasSilent) {
            Log.d(TAG, "tell: media volume ${if (silent) "reached 0" else "is above 0"}") // log-safe: a boolean
            lastWasSilent = silent
        }
        view.post {
            try {
                view.evaluateJavascript(DeviceVolume.script(fraction), null)
            } catch (e: Exception) {
                Log.w(TAG, "tell: not delivered: ${e.javaClass.simpleName}")
            }
        }
    }

    companion object {
        private const val TAG = "DeviceVolumeWatch"
        /** The system's own (hidden) volume-changed action and its stream extra. */
        private const val ACTION = "android.media.VOLUME_CHANGED_ACTION"
        private const val EXTRA_STREAM_TYPE = "android.media.EXTRA_VOLUME_STREAM_TYPE"

        /**
         * The music stream's volume as a fraction, or null when it cannot be read (logged). The ONE
         * reader: the page's pull at attach and this watch's pushes answer the same question.
         */
        fun read(context: Context): Double? {
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            if (audio == null) {
                Log.w(TAG, "read: no audio service")
                return null
            }
            return try {
                DeviceVolume.fraction(
                    audio.getStreamVolume(AudioManager.STREAM_MUSIC),
                    audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                )
            } catch (e: Exception) {
                Log.w(TAG, "read: the music volume threw: ${e.javaClass.simpleName}")
                null
            }
        }
    }
}
