package fr.emse.canari

import fr.emse.canari.volume.DeviceVolume
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The media volume the page is told: a fraction, silence at 0, nothing when the system cannot say. */
class DeviceVolumeTest {
    @Test
    fun `volume 0 is exactly 0 - the page shows the speaker struck`() {
        assertEquals(0.0, DeviceVolume.fraction(0, 15)!!, 0.0)
    }

    @Test
    fun `the maximum is 1 and a middle step is its fraction`() {
        assertEquals(1.0, DeviceVolume.fraction(15, 15)!!, 0.0)
        assertEquals(0.4, DeviceVolume.fraction(6, 15)!!, 1e-9)
    }

    @Test
    fun `a reading outside the range is clamped, never sent as is`() {
        assertEquals(1.0, DeviceVolume.fraction(20, 15)!!, 0.0)
        assertEquals(0.0, DeviceVolume.fraction(-3, 15)!!, 0.0)
    }

    @Test
    fun `a stream with no maximum tells the page nothing`() {
        assertNull(DeviceVolume.fraction(5, 0))
        assertNull(DeviceVolume.fraction(5, -1))
    }

    @Test
    fun `the script dispatches the event the page listens for`() {
        assertEquals(
            "window.dispatchEvent(new CustomEvent('canari-device-volume',{detail:{volume:0.0}}))",
            DeviceVolume.script(0.0)
        )
    }
}
