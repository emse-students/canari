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
 * video speaker shows a struck glyph at volume 0 (`videoSound.effectiveMuted`). Started at
 * `onResume` (which also sends the current value, so the page knows it at once) and stopped at
 * `onPause`; the system's volume-changed broadcast keeps it current between the two.
 */
class DeviceVolumeWatch(private val context: Context, private val webView: () -> WebView?) {
    private var receiver: BroadcastReceiver? = null

    /** Registers the listener (once) and sends the current volume. */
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
            Log.w(TAG, "start: the volume listener was not registered, the page shows the reader's answer only: ${e.javaClass.simpleName}")
            return
        }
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

    private fun tell() {
        val view = webView()
        if (view == null) {
            Log.d(TAG, "tell: no page is attached, nothing sent")
            return
        }
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        if (audio == null) {
            Log.w(TAG, "tell: no audio service, nothing sent")
            return
        }
        val fraction = DeviceVolume.fraction(
            audio.getStreamVolume(AudioManager.STREAM_MUSIC),
            audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        )
        if (fraction == null) {
            Log.w(TAG, "tell: the music stream reports no maximum, nothing sent")
            return
        }
        Log.d(TAG, "tell: media volume ${(fraction * 100).toInt()}%") // log-safe: a percentage
        view.post {
            try {
                view.evaluateJavascript(DeviceVolume.script(fraction), null)
            } catch (e: Exception) {
                Log.w(TAG, "tell: not delivered: ${e.javaClass.simpleName}")
            }
        }
    }

    private companion object {
        const val TAG = "DeviceVolumeWatch"
        /** The system's own (hidden) volume-changed action and its stream extra. */
        const val ACTION = "android.media.VOLUME_CHANGED_ACTION"
        const val EXTRA_STREAM_TYPE = "android.media.EXTRA_VOLUME_STREAM_TYPE"
    }
}
