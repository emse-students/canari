package fr.emse.canari

import fr.emse.canari.push.NativePushAnswer
import fr.emse.canari.push.NativePushAnswer.Outcome
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The push entry points that used to answer a bare boolean answer a typed cause. The cases are the
 * shared contract (`libs/contracts/native-push-answer.cases.json`), which the Rust side's test also
 * reads.
 */
class NativePushAnswerTest {

    private val contract = JSONObject(
        File(System.getProperty("user.dir"), "../../../libs/contracts/native-push-answer.cases.json").readText(),
    )

    private fun set(a: org.json.JSONArray): Set<String> = (0 until a.length()).map { a.getString(it) }.toSet()

    @Test
    fun everyEntryPointsClosedCauseSetIsTheContracts() {
        val entries = contract.getJSONObject("entries")
        assertEquals(set(entries.names()), NativePushAnswer.ENTRIES.keys)
        for ((entry, causes) in NativePushAnswer.ENTRIES) {
            val e = entries.getJSONObject(entry)
            assertEquals("$entry failed", set(e.getJSONArray("failed")), causes.failed)
            assertEquals("$entry declined", set(e.getJSONArray("declined")), causes.declined)
        }
    }

    @Test
    fun everyContractCaseParsesAsItsOutcome() {
        val cases = contract.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val token = c.getString("token")
            val expected = when (c.getString("outcome")) {
                "ok" -> Outcome.Ok
                "declined" -> Outcome.Declined(c.getString("cause"))
                "failed" -> Outcome.Failed(c.getString("cause"))
                else -> Outcome.Unreadable(token)
            }
            assertEquals("${c.getString("entry")} token '$token'", expected, NativePushAnswer.parse(c.getString("entry"), token))
        }
    }

    @Test
    fun aSlotThatMovedIsAFactForTheSettleAndAFaultForTheFinish() {
        assertEquals(Outcome.Declined("slot-moved"), NativePushAnswer.parse(NativePushAnswer.SETTLE, "declined:slot-moved"))
        assertEquals(Outcome.Failed("slot-moved"), NativePushAnswer.parse(NativePushAnswer.FINISH, "failed:slot-moved"))
        assertEquals(Outcome.Unreadable("declined:slot-moved"), NativePushAnswer.parse(NativePushAnswer.FINISH, "declined:slot-moved"))
    }

    @Test
    fun aNullOrAnUnknownEntryIsUnreadable() {
        assertEquals(Outcome.Unreadable(null), NativePushAnswer.parse(NativePushAnswer.SWEEP, null))
        assertEquals(Outcome.Unreadable("ok"), NativePushAnswer.parse("nativeNothing", "ok"))
    }

    @Test
    fun aLogLineNamesTheCause() {
        assertTrue(NativePushAnswer.describe(Outcome.Failed("database")).contains("database"))
        assertTrue(NativePushAnswer.describe(Outcome.Unreadable("true")).contains("true"))
    }
}
