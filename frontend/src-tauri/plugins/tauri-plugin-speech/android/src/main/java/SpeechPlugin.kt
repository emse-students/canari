package app.tauri.speech

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import androidx.annotation.RequiresApi
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileInputStream
import java.util.concurrent.atomic.AtomicBoolean

private const val TAG = "SpeechPlugin"
private const val MIC_ALIAS = "microphone"

/**
 * Transcribes a voice note with Android's OWN on-device recogniser: `createOnDeviceSpeechRecognizer`
 * (API 31), fed a file through `EXTRA_AUDIO_SOURCE` (API 33). It never touches the network
 * recogniser: a missing language pack is a refusal the user reads, not a reason to go online
 * (charter principle 1, `docs/wiki/frontend/voice-transcription-native.md`).
 *
 * WRITTEN FROM THE PLATFORM DOCUMENTATION, NOT YET RUN ON A PHONE: a reading decides whether the
 * recogniser reads a long file to its end and whether it wants the microphone permission for a file.
 */
@TauriPlugin(
    permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = MIC_ALIAS)]
)
class SpeechPlugin(private val activity: Activity) : Plugin(activity) {
    @InvokeArg
    class TranscribeArgs {
        lateinit var path: String
        lateinit var language: String
    }

    private val main = Handler(Looper.getMainLooper())

    /**
     * The one transcription in flight, as the way to end it: a refusal plus the recogniser's
     * destruction. Main thread only. The platform recogniser serves one request at a time, so a
     * second call while one runs is refused, and an activity that dies ends the one in flight
     * (a recogniser that never calls back is tied to this event, not to a timer).
     */
    private var endInFlight: ((String) -> Unit)? = null

    override fun onDestroy() {
        main.post {
            if (endInFlight != null) Log.w(TAG, "onDestroy: ending the transcription in flight")
            endInFlight?.invoke(SpeechRefusals.FAILED)
        }
    }

    private fun refuse(invoke: Invoke, refusal: String) {
        val result = JSObject()
        result.put("refusal", refusal)
        invoke.resolve(result)
    }

    /** Whether this phone has an on-device recogniser that can read a file (Android 13+). */
    @Command
    fun availability(invoke: Invoke) {
        val ok =
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)
        Log.d(TAG, "availability: sdk=${Build.VERSION.SDK_INT} available=$ok")
        val result = JSObject()
        result.put("available", ok)
        invoke.resolve(result)
    }

    @Command
    fun transcribe(invoke: Invoke) {
        val args = invoke.parseArgs(TranscribeArgs::class.java)
        Log.d(TAG, "transcribe: sdk=${Build.VERSION.SDK_INT}")
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            Log.w(TAG, "transcribe: refused, this Android cannot read a file offline")
            refuse(invoke, SpeechRefusals.OS_TOO_OLD)
            return
        }
        start(invoke, args, askedForMicrophone = false)
    }

    /** Runs after the system's permission dialog, which is only ever shown by [askThenRetry]. */
    @PermissionCallback
    fun microphoneAnswer(invoke: Invoke) {
        if (getPermissionState(MIC_ALIAS) == PermissionState.GRANTED) {
            Log.d(TAG, "microphoneAnswer: granted, retrying once")
            start(invoke, invoke.parseArgs(TranscribeArgs::class.java), askedForMicrophone = true)
        } else {
            Log.w(TAG, "microphoneAnswer: denied")
            refuse(invoke, SpeechRefusals.PERMISSION_DENIED)
        }
    }

    /**
     * The recogniser said it lacks a permission: ask for the microphone ONCE and retry, never up
     * front (a file source may not need it at all). Already asked, or already granted and still
     * refused, is a refusal the user reads.
     */
    private fun askThenRetry(invoke: Invoke, askedForMicrophone: Boolean) {
        if (askedForMicrophone || getPermissionState(MIC_ALIAS) == PermissionState.GRANTED) {
            Log.w(TAG, "askThenRetry: permission refused again, giving up")
            refuse(invoke, SpeechRefusals.PERMISSION_DENIED)
            return
        }
        Log.d(TAG, "askThenRetry: the recogniser wants the microphone permission")
        requestPermissionForAlias(MIC_ALIAS, invoke, "microphoneAnswer")
    }

    private fun start(invoke: Invoke, args: TranscribeArgs, askedForMicrophone: Boolean) {
        // The Rust command wrote the file under our cache directory; anything else is refused.
        val file = File(args.path)
        val inCache = isUnder(activity.cacheDir.canonicalPath, file.canonicalPath)
        if (!inCache || !file.isFile) {
            Log.e(TAG, "ERROR start: the audio file is not under the cache directory or is missing")
            refuse(invoke, SpeechRefusals.FAILED)
            return
        }
        main.post { checkPackThenListen(invoke, file, args.language, askedForMicrophone) }
    }

    /** Main thread: the recogniser and its callbacks live there. */
    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun checkPackThenListen(
        invoke: Invoke,
        file: File,
        language: String,
        askedForMicrophone: Boolean,
    ) {
        if (endInFlight != null) {
            Log.w(TAG, "checkPackThenListen: another transcription is running, refused")
            refuse(invoke, SpeechRefusals.FAILED)
            return
        }
        if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)) {
            Log.w(TAG, "checkPackThenListen: no on-device recogniser on this phone")
            refuse(invoke, SpeechRefusals.OS_TOO_OLD)
            return
        }
        val recognizer =
            try {
                SpeechRecognizer.createOnDeviceSpeechRecognizer(activity)
            } catch (e: Exception) {
                Log.e(TAG, "ERROR checkPackThenListen: the recogniser could not be created: ${e.javaClass.simpleName}")
                refuse(invoke, SpeechRefusals.FAILED)
                return
            }
        val settled = AtomicBoolean(false)
        /** Ends the run once: `answer` runs first (it resolves the invoke), then the recogniser dies. */
        fun settle(answer: () -> Unit) {
            if (!settled.compareAndSet(false, true)) return
            endInFlight = null
            try {
                answer()
            } finally {
                try {
                    recognizer.destroy()
                } catch (e: Exception) {
                    Log.w(TAG, "settle: destroy failed: ${e.javaClass.simpleName}")
                }
            }
        }
        /** The run ended with a recogniser error code: a permission error asks once, the rest refuse. */
        fun settleError(code: Int) {
            if (refusalForError(code) == SpeechRefusals.PERMISSION_DENIED) {
                settle { askThenRetry(invoke, askedForMicrophone) }
            } else {
                settle { refuse(invoke, refusalForError(code)) }
            }
        }
        endInFlight = { refusal -> settle { refuse(invoke, refusal) } }
        val probe = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
        try {
            recognizer.checkRecognitionSupport(
                probe,
                activity.mainExecutor,
                object : RecognitionSupportCallback {
                    override fun onSupportResult(support: RecognitionSupport) {
                        val pack =
                            languagePackState(
                                language,
                                support.installedOnDeviceLanguages,
                                support.supportedOnDeviceLanguages,
                            )
                        Log.d(TAG, "onSupportResult: pack=$pack") // log-safe: an enum constant naming a pack state, no language and no content
                        if (pack != LanguagePack.INSTALLED) {
                            Log.w(TAG, "onSupportResult: the offline language pack is not installed")
                            settle { refuse(invoke, SpeechRefusals.LANGUAGE_PACK_MISSING) }
                            return
                        }
                        listen(invoke, file, language, recognizer, ::settle, ::settleError)
                    }

                    override fun onError(error: Int) {
                        val code = error
                        Log.e(TAG, "ERROR onError: checkRecognitionSupport failed, code=$code")
                        settleError(code)
                    }
                },
            )
        } catch (e: Exception) {
            Log.e(TAG, "ERROR checkPackThenListen: checkRecognitionSupport threw: ${e.javaClass.simpleName}")
            settle { refuse(invoke, SpeechRefusals.FAILED) }
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun listen(
        invoke: Invoke,
        file: File,
        language: String,
        recognizer: SpeechRecognizer,
        settle: (() -> Unit) -> Unit,
        settleError: (Int) -> Unit,
    ) {
        // A pipe, so the recogniser reads raw PCM and the 44 header bytes never reach it as sound.
        val pipe = ParcelFileDescriptor.createPipe()
        val readSide = pipe[0]
        val writeSide = pipe[1]
        Thread {
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(writeSide).use { out ->
                    FileInputStream(file).use { input ->
                        input.skip(WAV_HEADER_BYTES.toLong())
                        input.copyTo(out)
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "listen: feeding the audio failed: ${e.javaClass.simpleName}")
            }
        }.start()
        val intent =
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, readSide)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, android.media.AudioFormat.ENCODING_PCM_16BIT)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, 16000)
        recognizer.setRecognitionListener(
            object : RecognitionListener {
                override fun onResults(results: Bundle?) {
                    val text =
                        results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            ?.firstOrNull()
                            ?.trim()
                    Log.d(TAG, "onResults: chars=${text?.length ?: 0}")
                    settle {
                        readSide.close()
                        if (text.isNullOrEmpty()) {
                            refuse(invoke, SpeechRefusals.NO_SPEECH)
                        } else {
                            val result = JSObject()
                            result.put("text", text)
                            invoke.resolve(result)
                        }
                    }
                }

                override fun onError(error: Int) {
                    val code = error
                    Log.w(TAG, "onError: the recogniser ended with code=$code")
                    readSide.close()
                    settleError(code)
                }

                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            }
        )
        try {
            Log.d(TAG, "listen: started")
            recognizer.startListening(intent)
        } catch (e: Exception) {
            Log.e(TAG, "ERROR listen: startListening threw: ${e.javaClass.simpleName}")
            readSide.close()
            settle { refuse(invoke, SpeechRefusals.FAILED) }
        }
    }
}
