package fr.emse.canari.volume

/**
 * The phone's media volume as the page wants it (a fraction, 0 is silence), and the script that
 * tells it. NO ANDROID IMPORT: `android-tests` compiles this package, so the arithmetic is tested
 * on a plain JVM (the producer, `DeviceVolumeWatch`, is the part that needs Android).
 */
object DeviceVolume {
    /** The `CustomEvent` `deviceVolumeBridge.ts` listens for. */
    const val EVENT = "canari-device-volume"

    /**
     * [current] over [max] as a fraction in [0, 1]. A [max] that is not positive (a stream the
     * system could not describe) answers null: the page is told nothing rather than a guess.
     */
    fun fraction(current: Int, max: Int): Double? {
        if (max <= 0) return null
        return current.coerceIn(0, max).toDouble() / max.toDouble()
    }

    /** The script that dispatches [fraction] to the page; a number only, so nothing is spliced as code. */
    fun script(fraction: Double): String =
        "window.dispatchEvent(new CustomEvent('$EVENT',{detail:{volume:$fraction}}))"
}
