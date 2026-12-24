package fr.emse.canari

import fr.emse.canari.push.AdmissionCatchUp
import fr.emse.canari.push.AdmissionCatchUp.Plan
import fr.emse.canari.push.AdmissionHold.End
import fr.emse.canari.push.AdmissionHold.Why
import fr.emse.canari.push.ServerFetch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a background admission does with the commit log's answer before it builds the Add. */
class AdmissionCatchUpTest {
    private fun body(
        commits: Int = 0,
        queued: String? = """{"count":0,"epochs":[],"unreadable":0}""",
        extra: String = "",
    ): String {
        val list = (1..commits).joinToString(",") { """{"baseEpoch":$it,"proto":"c$it"}""" }
        val q = queued?.let { ""","queuedFrames":$it""" }.orEmpty()
        return """{"commits":[$list],"activeEpoch":9,"belowFloor":false$extra$q}"""
    }

    @Test
    fun `the commits and the queued epochs go to the prepare and the reached epoch is the phone's plus the commits`() {
        val plan = AdmissionCatchUp.plan(
            ServerFetch.Got(body(commits = 2, queued = """{"count":3,"epochs":[4,5],"unreadable":0}""")),
            epoch = 4,
            userId = "u1",
        )
        assertEquals(Plan.Proceed("""["c1","c2"]""", "[4,5]", 6L), plan)
    }

    @Test
    fun `a current phone with nothing queued proceeds with an empty list`() {
        assertEquals(Plan.Proceed("[]", "[]", 4L), AdmissionCatchUp.plan(ServerFetch.Got(body()), 4, "u1"))
    }

    /** Never prepare on a base nobody checked: an unknown queue keeps the request, with commits OR without. */
    @Test
    fun `an unknown queue keeps the request whether or not there are commits`() {
        val hold = End.Hold(Why.UNREACHABLE, "u1")
        listOf(null, """{"count":1,"epochs":[],"unreadable":1}""").forEach { queued ->
            listOf(0, 1).forEach { commits ->
                val plan = AdmissionCatchUp.plan(ServerFetch.Got(body(commits = commits, queued = queued)), 4, "u1")
                assertTrue("$queued/$commits: $plan", plan is Plan.Stop && plan.end == hold)
            }
        }
    }

    @Test
    fun `a log that cannot supply the commits ends the request instead of preparing on a stale base`() {
        val below = AdmissionCatchUp.plan(ServerFetch.Got(body(extra = "").replace(""""belowFloor":false""", """"belowFloor":true""")), 4, "u1")
        assertTrue(below is Plan.Stop && below.end == End.Done)
        val holed = AdmissionCatchUp.plan(ServerFetch.Got(body(commits = 1, extra = ""","gapAt":6""")), 4, "u1")
        assertTrue(holed is Plan.Stop && holed.end == End.Done)
    }

    @Test
    fun `no network and a body that cannot be read keep the request, a refusal of this device ends it`() {
        val hold = End.Hold(Why.UNREACHABLE, "u1")
        assertEquals(hold, (AdmissionCatchUp.plan(ServerFetch.Unreachable("UnknownHostException"), 4, "u1") as Plan.Stop).end)
        assertEquals(hold, (AdmissionCatchUp.plan(ServerFetch.Unreadable("JSONException"), 4, "u1") as Plan.Stop).end)
        assertEquals(hold, (AdmissionCatchUp.plan(ServerFetch.Got("<html>"), 4, "u1") as Plan.Stop).end)
        assertEquals(hold, (AdmissionCatchUp.plan(ServerFetch.Answered(503), 4, "u1") as Plan.Stop).end)
        assertEquals(End.Done, (AdmissionCatchUp.plan(ServerFetch.Answered(403), 4, "u1") as Plan.Stop).end)
    }

    @Test
    fun `an unread epoch ends the request`() {
        val plan = AdmissionCatchUp.plan(ServerFetch.Answered(0), -1, "u1")
        assertTrue(plan is Plan.Stop && plan.end == End.Done)
    }

    @Test
    fun `the reading keeps the commits in the order the server listed them`() {
        val r = AdmissionCatchUp.read(body(commits = 3))
        assertEquals(3, r.commitCount)
        assertEquals("""["c1","c2","c3"]""", r.commitsJson)
        assertNull(r.gapAt)
    }
}
