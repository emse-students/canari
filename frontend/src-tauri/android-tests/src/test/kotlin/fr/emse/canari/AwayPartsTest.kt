package fr.emse.canari

import fr.emse.canari.upload.AWAY_MAX_TRIES
import fr.emse.canari.upload.AwayRun
import fr.emse.canari.upload.AwayRunState
import fr.emse.canari.upload.PartVerdict
import fr.emse.canari.upload.awayBackoffSecs
import fr.emse.canari.upload.awayUrlAccepted
import fr.emse.canari.upload.isUploadId
import fr.emse.canari.upload.keepAwayPart
import fr.emse.canari.upload.needsAwayRun
import fr.emse.canari.upload.partFileName
import fr.emse.canari.upload.partIndexOf
import fr.emse.canari.upload.partVerdict
import fr.emse.canari.upload.sendAwayParts
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AwayPartsTest {
    private val held = 200 to "{\"index\":0,\"receivedCount\":1}"

    private fun dirOf(vararg indexes: Int): File {
        val dir = Files.createTempDirectory("away").toFile()
        indexes.forEach { File(dir, partFileName(it)).writeBytes(byteArrayOf(it.toByte())) }
        return dir
    }

    @Test
    fun `only a session id names a directory, and only a part file a part`() {
        assertTrue(isUploadId("01234567-89ab-cdef-0123-456789abcdef"))
        assertFalse(isUploadId("../../files"))
        assertEquals(12, partIndexOf(partFileName(12)))
        assertNull(partIndexOf("12.part.tmp"))
        assertNull(partIndexOf("-1.part"))
    }

    @Test
    fun `a ticket leaves only over https outside a debug build`() {
        assertTrue(awayUrlAccepted("https://example.org/api", false))
        assertFalse(awayUrlAccepted("http://example.org/api", false))
        assertTrue(awayUrlAccepted("http://localhost/api", true))
    }

    @Test
    fun `the body says who answered`() {
        assertEquals(PartVerdict.SENT, partVerdict(200, held.second))
        assertEquals(PartVerdict.RETRY, partVerdict(200, "<html>portal</html>"))
        assertEquals(PartVerdict.DROP, partVerdict(401, "{\"statusCode\":401}"))
        assertEquals(PartVerdict.DROP, partVerdict(409, "{\"statusCode\":409}"))
        assertEquals(PartVerdict.RETRY, partVerdict(403, "<html>portal</html>"))
        assertEquals(PartVerdict.RETRY, partVerdict(429, "{\"statusCode\":429}"))
        assertEquals(PartVerdict.RETRY, partVerdict(502, ""))
        assertEquals(PartVerdict.RETRY, partVerdict(302, ""))
    }

    @Test
    fun `parts go lowest first and each goes once held`() {
        val dir = dirOf(10, 2, 0)
        val sent = mutableListOf<Int>()
        val run = sendAwayParts(dir, { false }) { index, bytes ->
            assertEquals(index.toByte(), bytes.single())
            sent += index
            held
        }
        assertEquals(AwayRun.DONE, run)
        assertEquals(listOf(0, 2, 10), sent)
        assertTrue(dir.listFiles()!!.isEmpty())
    }

    @Test
    fun `no answer keeps the part and what follows it`() {
        val dir = dirOf(0, 1)
        assertEquals(AwayRun.LATER, sendAwayParts(dir, { false }) { _, _ -> throw IOException("down") })
        assertEquals(2, dir.listFiles()!!.count { partIndexOf(it.name) != null })
    }

    @Test
    fun `a refusal from the API ends the upload here`() {
        val dir = dirOf(0, 1)
        assertEquals(AwayRun.DONE, sendAwayParts(dir, { false }) { _, _ -> 404 to "{\"statusCode\":404}" })
        assertFalse(dir.exists())
    }

    @Test
    fun `parts written while a run runs add one run behind it, not one each`() {
        val runs = mutableListOf(AwayRunState.RUNNING)
        repeat(22) { if (needsAwayRun(runs)) runs += AwayRunState.BLOCKED }
        assertEquals(listOf(AwayRunState.RUNNING, AwayRunState.BLOCKED), runs)
    }

    @Test
    fun `a run not yet started is enough for every part`() {
        val runs = mutableListOf<AwayRunState>()
        repeat(22) { if (needsAwayRun(runs)) runs += AwayRunState.BLOCKED }
        assertEquals(listOf(AwayRunState.BLOCKED), runs)
        assertTrue(needsAwayRun(listOf(AwayRunState.SUCCEEDED, AwayRunState.FAILED, AwayRunState.CANCELLED)))
    }

    @Test
    fun `a part written after a run's listing is sent by the run behind it`() {
        val dir = dirOf(0)
        val runs = mutableListOf(AwayRunState.RUNNING)
        val sent = mutableListOf<Int>()
        sendAwayParts(dir, { false }) { index, _ ->
            File(dir, partFileName(1)).writeBytes(byteArrayOf(1))
            if (needsAwayRun(runs)) runs += AwayRunState.BLOCKED
            sent += index
            held
        }
        assertEquals(listOf(0), sent)
        assertEquals(listOf(AwayRunState.RUNNING, AwayRunState.BLOCKED), runs)
        sendAwayParts(dir, { false }) { index, _ ->
            sent += index
            held
        }
        assertEquals(listOf(0, 1), sent)
    }

    private val queued = CompletableFuture.completedFuture(Unit)

    @Test
    fun `a running run gets one behind it and a waiting one none`() {
        for (state in AwayRunState.entries) {
            var enqueued = 0
            keepAwayPart(dirOf(), 0, byteArrayOf(0), { listOf(state) }) {
                enqueued++
                queued
            }
            val waiting = state == AwayRunState.ENQUEUED || state == AwayRunState.BLOCKED
            assertEquals(state.name, if (waiting) 0 else 1, enqueued)
        }
    }

    @Test
    fun `the runs are read once the part has its name`() {
        val dir = dirOf()
        var listed = emptyList<String>()
        keepAwayPart(dir, 3, byteArrayOf(3), {
            listed = dir.list()!!.toList()
            emptyList()
        }) { queued }
        assertEquals(listOf(partFileName(3)), listed)
    }

    @Test
    fun `the part is kept only once its run is known to be queued`() {
        val failed = CompletableFuture<Unit>().apply { completeExceptionally(IOException("database")) }
        assertThrows(ExecutionException::class.java) {
            keepAwayPart(dirOf(), 0, byteArrayOf(0), { emptyList() }) { failed }
        }
    }

    private val portal = 502 to "<html>bad gateway</html>"

    @Test
    fun `an answer that is not the API's is counted and gives the part up at the cap`() {
        val dir = dirOf(0)
        val given = mutableListOf<Pair<Int, Int>>()
        var calls = 0
        fun run() = sendAwayParts(dir, { false }, gaveUp = { i, n -> given += i to n }) { _, _ ->
            calls++
            portal
        }
        repeat(AWAY_MAX_TRIES - 1) { assertEquals(AwayRun.LATER, run()) }
        assertTrue(File(dir, partFileName(0)).exists())
        assertEquals(AwayRun.DONE, run())
        assertEquals(listOf(0 to AWAY_MAX_TRIES), given)
        assertEquals(AWAY_MAX_TRIES, calls)
        assertTrue(dir.listFiles()!!.isEmpty())
    }

    @Test
    fun `a part is given up when the next try would start after its ticket`() {
        val dir = dirOf(0, 1)
        val handed = 1_000_000L
        dir.listFiles()!!.forEach { assertTrue(it.setLastModified(handed * 1000)) }
        val ends = handed + 24 * 60 * 60
        val given = mutableListOf<Int>()
        fun run(now: Long) =
            sendAwayParts(dir, { false }, { now }, 60, { i, _ -> given += i }) { _, _ -> throw IOException("down") }
        assertEquals(AwayRun.LATER, run(ends - 61))
        // The first goes, and the run carries on to the next, which is over too.
        assertEquals(AwayRun.DONE, run(ends - 60))
        assertEquals(listOf(0, 1), given)
        assertTrue(dir.listFiles()!!.isEmpty())
    }

    @Test
    fun `a part held leaves no count, and one handed over again starts anew`() {
        val dir = dirOf(0)
        sendAwayParts(dir, { false }) { _, _ -> portal }
        assertEquals("1", File(dir, "0.tries").readText())
        File(dir, partFileName(0)).delete() // a rename over a file is refused on Windows
        keepAwayPart(dir, 0, byteArrayOf(0), { emptyList() }) { queued }
        assertEquals(listOf(partFileName(0)), dir.list()!!.toList())
        sendAwayParts(dir, { false }) { _, _ -> portal }
        sendAwayParts(dir, { false }) { _, _ -> held }
        assertTrue(dir.listFiles()!!.isEmpty())
    }

    @Test
    fun `the wait before the next run doubles up to WorkManager's ceiling`() {
        assertEquals(30L, awayBackoffSecs(0))
        assertEquals(60L, awayBackoffSecs(1))
        assertEquals(18_000L, awayBackoffSecs(10))
        assertEquals(18_000L, awayBackoffSecs(1000))
    }

    @Test
    fun `a cancelled run sends nothing more`() {
        val dir = dirOf(0, 1)
        var calls = 0
        sendAwayParts(dir, { calls > 0 }) { _, _ ->
            calls++
            held
        }
        assertEquals(1, calls)
    }
}
