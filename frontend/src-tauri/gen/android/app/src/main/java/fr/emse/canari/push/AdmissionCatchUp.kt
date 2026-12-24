package fr.emse.canari.push

import org.json.JSONObject

/**
 * WHAT A BACKGROUND ADMISSION KNOWS OF ITS GROUP BEFORE IT BUILDS THE ADD (2026-12-24).
 *
 * A phone whose `mls.bin` is behind its group would build the Add on an epoch the gate refuses
 * (`epoch_mismatch`). The prepare can apply the group's missed commits in memory first, but writing
 * that state moves it on, and the state keeps only the secrets of its last two epochs: a frame still
 * queued for the app would be unreadable for good. So the bound is derived from a FACT the server
 * holds - the epochs of the frames still queued for THIS device in THIS group - never from a count
 * of commits ([the wiki](docs/wiki/services/chat-delivery-mls-background-welcome.md)).
 *
 * This reads the one answer (`POST mls/push/commits`: the commits, and `queuedFrames`) and decides
 * what the request does next. Pure and compiled by the JVM test project, so nothing here may import
 * Android.
 */
object AdmissionCatchUp {
    /** The commit log's answer, read. [queuedEpochsJson] is null when the queue was NOT read (unknown). */
    data class Reading(
        val commitsJson: String,
        val commitCount: Int,
        val belowFloor: Boolean,
        val gapAt: Long?,
        val queuedEpochsJson: String?,
    )

    /** What the request does next. */
    sealed interface Plan {
        /**
         * Prepare, handing over [commitsJson] and [queuedEpochsJson] ("" = unknown). [reached] is the
         * epoch the phone's commits bring the group to, or -1 when its epoch was not read.
         */
        data class Proceed(val commitsJson: String, val queuedEpochsJson: String, val reached: Long) : Plan

        /** End here: [end] is what the request becomes, [why] the one line that says it. */
        data class Stop(val end: AdmissionHold.End, val why: String) : Plan
    }

    /** Reads the response body. Throws `JSONException` on a body that is not the answer's shape. */
    fun read(body: String): Reading {
        val json = JSONObject(body)
        val commits = json.optJSONArray("commits")
        val protos = org.json.JSONArray()
        if (commits != null) {
            for (i in 0 until commits.length()) {
                val proto = commits.optJSONObject(i)?.optString("proto")
                if (!proto.isNullOrEmpty()) protos.put(proto)
            }
        }
        val queued = json.optJSONObject("queuedFrames")
        val queuedEpochs = queued?.takeIf { it.optInt("unreadable", 1) == 0 }?.optJSONArray("epochs")
        return Reading(
            commitsJson = protos.toString(),
            commitCount = protos.length(),
            belowFloor = json.optBoolean("belowFloor", false),
            gapAt = if (json.has("gapAt")) json.optLong("gapAt") else null,
            queuedEpochsJson = queuedEpochs?.toString(),
        )
    }

    /**
     * Decides from the fetch, for a phone at [epoch] (negative: not read, so the request
     * ends). A server not reached or an answer that cannot be read
     * KEEPS the request; a refusal of this device (4xx) and a log that cannot supply the commits end
     * it, typed; nothing is ever prepared on a base nobody checked.
     */
    fun plan(fetch: ServerFetch, epoch: Long, userId: String): Plan {
        if (epoch < 0) return Plan.Stop(AdmissionHold.End.Done, "this phone's epoch for the group is unknown - nothing to build on")
        return when (fetch) {
            is ServerFetch.Unreachable -> Plan.Stop(AdmissionHold.End.Hold(AdmissionHold.Why.UNREACHABLE, userId), "the commit fetch could not reach the server (${fetch.cause})")
            is ServerFetch.Unreadable -> Plan.Stop(AdmissionHold.End.Hold(AdmissionHold.Why.UNREACHABLE, userId), "the commit answer could not be read (${fetch.cause})")
            is ServerFetch.Answered ->
                if (fetch.httpCode == 429 || fetch.httpCode >= 500) {
                    Plan.Stop(AdmissionHold.End.Hold(AdmissionHold.Why.UNREACHABLE, userId), "the commit fetch answered ${fetch.httpCode}")
                } else {
                    // 403 is "not a member of this group": no replay changes that.
                    Plan.Stop(AdmissionHold.End.Done, "the commit fetch was refused (${fetch.httpCode})")
                }
            is ServerFetch.Got -> {
                val reading = try {
                    read(fetch.body)
                } catch (e: Exception) {
                    return Plan.Stop(AdmissionHold.End.Hold(AdmissionHold.Why.UNREACHABLE, userId), "the commit answer could not be read (${e.javaClass.simpleName})")
                }
                when {
                    reading.belowFloor -> Plan.Stop(AdmissionHold.End.Done, "the commit log no longer reaches back to epoch $epoch (belowFloor) - left to the foreground")
                    reading.gapAt != null -> Plan.Stop(AdmissionHold.End.Done, "the commit log is holed at epoch ${reading.gapAt} - left to the foreground")
                    // NOTHING IS PREPARED ON A BASE NOBODY CHECKED, with commits or without: the Add's own
                    // merge advances the epoch, so even a current phone needs the queue to know it strands nothing.
                    reading.queuedEpochsJson == null ->
                        Plan.Stop(AdmissionHold.End.Hold(AdmissionHold.Why.UNREACHABLE, userId), "the queue of this device was not read, so no bound is known - kept for a replay")
                    else -> Plan.Proceed(reading.commitsJson, reading.queuedEpochsJson.orEmpty(), epoch + reading.commitCount)
                }
            }
        }
    }
}
