package fr.emse.canari

import android.content.Context
import android.os.Build
import android.util.Base64
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkInfo
import androidx.work.Worker
import androidx.work.WorkerParameters
import fr.emse.canari.upload.AwayRun
import fr.emse.canari.upload.AwayRunState
import fr.emse.canari.upload.awayUrlAccepted
import fr.emse.canari.upload.isUploadId
import fr.emse.canari.upload.needsAwayRun
import fr.emse.canari.upload.partFileName
import fr.emse.canari.upload.sendAwayParts
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Sends the parts the page left when the app went off the screen (`upload/AwayParts.kt`), with the
 * session's upload ticket and nothing else: it cannot complete a session, so the file is published
 * when the app is opened again. It ends on the server's facts - every part held, or a refusal (the
 * ticket lapses after 24 h) - never on a count of attempts.
 */
class AwayUploadWorker(context: Context, params: WorkerParameters) : Worker(context, params) {

    override fun doWork(): Result {
        val id = inputData.getString(KEY_ID)
        val url = inputData.getString(KEY_URL)
        val ticket = inputData.getString(KEY_TICKET)
        if (id == null || url == null || ticket == null || !isUploadId(id)) {
            Log.e(TAG, "doWork: malformed work data, nothing sent")
            return Result.success()
        }
        val dir = sessionDir(applicationContext, id)
        Log.d(TAG, "doWork: session $id") // log-safe: a random session id
        val run = sendAwayParts(dir, { isStopped }) { index, bytes -> put("$url/$id/parts/$index", ticket, bytes) }
        if (run == AwayRun.LATER) {
            Log.w(TAG, "doWork: session $id has parts still owed, asked again later") // log-safe: a random session id
            return Result.retry()
        }
        deleteIfEmpty(dir)
        return Result.success()
    }

    /** One part; returns the status and the body, throws [IOException] when no answer came. */
    private fun put(url: String, ticket: String, bytes: ByteArray): Pair<Int, String> {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "PUT"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            connection.setRequestProperty("X-Upload-Ticket", ticket)
            connection.setRequestProperty("Content-Type", "application/octet-stream")
            connection.doOutput = true
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
            val status = connection.responseCode
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
            Log.d(TAG, "put: HTTP $status") // log-safe: a status code
            return status to body
        } catch (e: IOException) {
            Log.w(TAG, "put: no answer: ${e.javaClass.simpleName}") // log-safe: class name only
            throw e
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        private const val TAG = "CanariAwayUpload"
        private const val WORK_TAG = "away_upload"
        private const val KEY_ID = "uploadId"
        private const val KEY_URL = "url"
        private const val KEY_TICKET = "ticket"
        private const val TIMEOUT_MS = 60_000

        /** One thread, so the page's writes and cancel are done in the order it asked for them. */
        private val files = Executors.newSingleThreadExecutor()

        private fun sessionDir(context: Context, id: String) = File(context.cacheDir, "upload-away/$id")

        private fun workName(id: String) = "away_upload_$id"

        /** On the writes' thread: a delete between their `mkdirs` and their write would lose a part. */
        private fun deleteIfEmpty(dir: File) {
            // `delete` refuses a directory that holds a part, which then has a run waiting for it.
            files.execute { dir.delete() }
        }

        /** Writes one sealed part and sees that a run over its session will send it (`canariUpload.part`). */
        fun part(context: Context, id: String, index: Int, url: String, ticket: String, base64: String, done: (Boolean) -> Unit) {
            if (!isUploadId(id) || index < 0 || !awayUrlAccepted(url, BuildConfig.DEBUG)) {
                Log.e(TAG, "part: refused, not a session id, a part index and an https address")
                done(false)
                return
            }
            files.execute {
                try {
                    val dir = sessionDir(context, id)
                    dir.mkdirs()
                    val partial = File(dir, "${partFileName(index)}.tmp")
                    partial.writeBytes(Base64.decode(base64, Base64.DEFAULT))
                    if (!partial.renameTo(File(dir, partFileName(index)))) throw IOException("rename refused")
                    // After the rename: a run counted as waiting must be able to list this part.
                    queueRun(context, id, url, ticket)
                    done(true)
                } catch (e: IOException) {
                    Log.e(TAG, "part: not written, the app sends it on return: ${e.javaClass.simpleName}") // log-safe: class name only
                    done(false)
                } catch (e: IllegalArgumentException) {
                    Log.e(TAG, "part: not base64, not written")
                    done(false)
                } catch (e: ExecutionException) {
                    Log.e(TAG, "part: no run queued, the app sends it on return: ${e.javaClass.simpleName}") // log-safe: class name only
                    done(false)
                } catch (e: InterruptedException) {
                    Log.e(TAG, "part: interrupted before a run was known, the app sends it on return")
                    Thread.currentThread().interrupt()
                    done(false)
                }
            }
        }

        /** The page is back and takes the upload over (`canariUpload.cancel`). */
        fun cancel(context: Context, id: String) {
            if (!isUploadId(id)) {
                Log.e(TAG, "cancel: refused, not a session id")
                return
            }
            files.execute {
                WorkManager.getInstance(context).cancelUniqueWork(workName(id))
                val dir = sessionDir(context, id)
                if (dir.exists() && !dir.deleteRecursively()) {
                    Log.w(TAG, "cancel: parts of $id left in the cache") // log-safe: a random session id
                }
            }
        }

        /** A sign-out or a revoke: every upload ends and every part goes (`canariUpload.cancelAll`). */
        fun cancelAll(context: Context) {
            files.execute {
                WorkManager.getInstance(context).cancelAllWorkByTag(WORK_TAG)
                val root = File(context.cacheDir, "upload-away")
                if (root.exists() && !root.deleteRecursively()) {
                    Log.w(TAG, "cancelAll: parts left in the cache")
                }
            }
        }

        /** Queues a run over [id]'s parts unless one is already waiting to list them ([needsAwayRun]). */
        private fun queueRun(context: Context, id: String, url: String, ticket: String) {
            val work = WorkManager.getInstance(context)
            val runs = work.getWorkInfosForUniqueWork(workName(id)).get().map { runState(it.state) }
            if (!needsAwayRun(runs)) {
                Log.d(TAG, "queueRun: session $id has a run waiting, it will send this part") // log-safe: a random session id
                return
            }
            Log.d(TAG, "queueRun: session $id, a run is queued (running=${AwayRunState.RUNNING in runs})") // log-safe: a random session id and a boolean
            val request = OneTimeWorkRequestBuilder<AwayUploadWorker>()
                .setInputData(
                    Data.Builder().putString(KEY_ID, id).putString(KEY_URL, url).putString(KEY_TICKET, ticket).build()
                )
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .addTag(WORK_TAG)
            // Expedited only where it needs no foreground notification (Android 12 on).
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                request.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            }
            // Appended, never kept: a running run past its listing would miss this part. Awaited, so the
            // next part's read sees this run.
            work.enqueueUniqueWork(workName(id), ExistingWorkPolicy.APPEND_OR_REPLACE, request.build()).result.get()
        }

        private fun runState(state: WorkInfo.State): AwayRunState = when (state) {
            WorkInfo.State.ENQUEUED, WorkInfo.State.BLOCKED -> AwayRunState.WAITING
            WorkInfo.State.RUNNING -> AwayRunState.RUNNING
            WorkInfo.State.SUCCEEDED, WorkInfo.State.FAILED, WorkInfo.State.CANCELLED -> AwayRunState.FINISHED
        }
    }
}
