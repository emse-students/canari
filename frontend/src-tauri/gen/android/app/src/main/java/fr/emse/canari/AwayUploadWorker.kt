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
import androidx.work.Worker
import androidx.work.WorkerParameters
import fr.emse.canari.upload.AwayRun
import fr.emse.canari.upload.AwayRunState
import fr.emse.canari.upload.AWAY_BACKOFF_SECS
import fr.emse.canari.upload.awayBackoffSecs
import fr.emse.canari.upload.awayUrlAccepted
import fr.emse.canari.upload.isUploadId
import fr.emse.canari.upload.keepAwayPart
import fr.emse.canari.upload.sendAwayParts
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

/**
 * Sends the parts the page left when the app went off the screen (`upload/AwayParts.kt`), with the
 * session's upload ticket and nothing else: it cannot complete a session, so the file is published
 * when the app is opened again. It ends on the server's facts - every part held, or a refusal - and,
 * for an answer that is never the API's, on a part's count of tries or its ticket's end.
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
        val run = sendAwayParts(
            dir,
            { isStopped },
            nextDelaySecs = awayBackoffSecs(runAttemptCount),
            gaveUp = { index, tries ->
                Log.w(TAG, "doWork: session $id part $index given up after $tries tries, the app sends it on return") // log-safe: a random session id and two counts
            },
        ) { index, bytes -> put("$url/$id/parts/$index", ticket, bytes) }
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
                    val work = WorkManager.getInstance(context)
                    val queued = keepAwayPart(
                        sessionDir(context, id),
                        index,
                        Base64.decode(base64, Base64.DEFAULT),
                        runs = { work.getWorkInfosForUniqueWork(workName(id)).get().map { AwayRunState.valueOf(it.state.name) } },
                        enqueue = { enqueue(work, id, url, ticket) },
                    )
                    Log.d(TAG, "part: session $id, run queued=$queued (else one is waiting)") // log-safe: a random session id and a boolean
                    done(true)
                } catch (e: IOException) {
                    Log.e(TAG, "part: not written, the app sends it on return: ${e.javaClass.simpleName}") // log-safe: class name only
                    done(false)
                } catch (e: IllegalArgumentException) {
                    Log.e(TAG, "part: not base64, not written")
                    done(false)
                } catch (e: ExecutionException) {
                    Log.e(TAG, "part: no run queued, the app sends it on return: ${e.javaClass.simpleName}, cause ${e.cause?.javaClass?.simpleName}") // log-safe: class names only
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

        /** Queues a run over [id]'s parts; when one is needed is [keepAwayPart]'s decision. */
        private fun enqueue(work: WorkManager, id: String, url: String, ticket: String): Future<*> {
            val request = OneTimeWorkRequestBuilder<AwayUploadWorker>()
                .setInputData(
                    Data.Builder().putString(KEY_ID, id).putString(KEY_URL, url).putString(KEY_TICKET, ticket).build()
                )
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, AWAY_BACKOFF_SECS, TimeUnit.SECONDS)
                .addTag(WORK_TAG)
            // Expedited only where it needs no foreground notification (Android 12 on).
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                request.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            }
            // Appended, never kept: a running run past its listing would miss this part.
            return work.enqueueUniqueWork(workName(id), ExistingWorkPolicy.APPEND_OR_REPLACE, request.build()).result
        }
    }
}
