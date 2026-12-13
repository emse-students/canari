package fr.emse.canari

import app.tauri.gallery.OneTimeGrant
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * THE ONE-TIME GRANT FACT (the save dialog kills the process under a "only this time" permission,
 * Mi 9T, 2026-11-30): a permission is one-time only when it is granted AND carries the flag.
 */
class OneTimeGrantTest {
    private val oneTime = OneTimeGrant.FLAG_PERMISSION_ONE_TIME

    @Test
    fun `the flag value is the platform's`() {
        assertEquals(65536, OneTimeGrant.FLAG_PERMISSION_ONE_TIME)
    }

    @Test
    fun `a granted permission with the flag is one-time`() {
        assertEquals(OneTimeGrant.ONE_TIME, OneTimeGrant.verdict(true, oneTime))
        assertEquals(OneTimeGrant.ONE_TIME, OneTimeGrant.verdict(true, oneTime or 0x3))
    }

    @Test
    fun `a granted permission without the flag is persistent`() {
        assertEquals(OneTimeGrant.WHILE_IN_USE_OR_ALWAYS, OneTimeGrant.verdict(true, 0))
        assertEquals(OneTimeGrant.WHILE_IN_USE_OR_ALWAYS, OneTimeGrant.verdict(true, 0x3))
    }

    @Test
    fun `a permission not granted is never one-time, whatever its stale flags say`() {
        assertEquals(OneTimeGrant.NOT_GRANTED, OneTimeGrant.verdict(false, oneTime))
        assertEquals(OneTimeGrant.NOT_GRANTED, OneTimeGrant.verdict(false, null))
    }

    @Test
    fun `a granted permission whose flags cannot be read is unreadable, never clean`() {
        assertEquals(OneTimeGrant.UNREADABLE, OneTimeGrant.verdict(true, null))
    }

    @Test
    fun `the held and unreadable lists are filtered and sorted`() {
        val verdicts = mapOf(
            "microphone" to OneTimeGrant.ONE_TIME,
            "camera" to OneTimeGrant.ONE_TIME,
            "other" to OneTimeGrant.UNREADABLE,
            "none" to OneTimeGrant.WHILE_IN_USE_OR_ALWAYS,
        )
        assertEquals(listOf("camera", "microphone"), OneTimeGrant.heldOneTime(verdicts))
        assertEquals(listOf("other"), OneTimeGrant.unreadable(verdicts))
    }
}
