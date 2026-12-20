package fr.emse.canari

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.util.Log
import fr.emse.canari.avatar.avatarFileStem
import fr.emse.canari.avatar.iconSampleSize
import java.io.File

/**
 * A member's face as a notification's LARGE ICON: the cache file, the bounded decode and the circle
 * crop, in ONE place for the two notifications that draw one - a chat push
 * ([CanariFirebaseMessagingService], which also FETCHES a missing face) and a new-mail notice
 * ([MailWatchBridge], which NEVER does: a face is not worth a request with no page alive).
 *
 * The rules that need no Android live in [avatarFileStem] and [iconSampleSize].
 */
object AvatarIcon {
    private const val TAG = "AvatarIcon"

    /** Cache file for a userId's avatar (`files/avatar_<id>.jpg`, filesystem-safe name). */
    fun cacheFile(filesDir: File, userId: String): File = File(filesDir, "${avatarFileStem(userId)}.jpg")

    /**
     * Edge length Android draws a notification large icon at, on THIS screen's density.
     *
     * Read from the platform instead of guessed: `notification_large_icon_width` is the dimension
     * the framework itself scales a large icon down to, so it is the smallest decode that costs
     * nothing visible - and it is the fact that spares us decoding an avatar at its upload
     * resolution only to discover how big it was.
     */
    fun sizePx(context: Context): Int =
        context.resources.getDimensionPixelSize(android.R.dimen.notification_large_icon_width)

    /**
     * Decodes an avatar no larger than the icon it becomes.
     *
     * THE RESOLUTION ON THE WIRE IS NOT OURS TO BOUND: no hop of MiGallery -> core-service -> the push
     * avatar route carries a size parameter, so what is cached is whatever its owner uploaded.
     * Decoding it whole allocated width*height*4 bytes here and again in [circleCrop], inside a
     * service process, where running out of memory does not soften the icon: it loses the NOTIFICATION.
     *
     * Two passes: `inJustDecodeBounds` reads the header only, then [iconSampleSize] takes the decode
     * down to the smallest power of two still at or above [target]. [circleCrop] covers the rest.
     *
     * @param decode Runs ONE decode pass under the given options. The same lambda serves a file and a
     *   byte array, which is why neither call site carries a copy of this.
     */
    fun decodeSampled(target: Int, quiet: Boolean = false, tag: String = TAG, decode: (BitmapFactory.Options) -> Bitmap?): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        decode(bounds)
        val shortest = minOf(bounds.outWidth, bounds.outHeight)
        if (shortest <= 0) {
            // The decoder reports -1 on bytes it cannot read at all. Saying so is the point: the
            // caller only sees a null, which is indistinguishable from "this user has no avatar".
            Log.w(tag, "decodeSampled: unreadable image header (${bounds.outWidth}x${bounds.outHeight})")
            return null
        }
        val sample = iconSampleSize(shortest, target)
        if (!quiet) Log.d(tag, "decodeSampled: ${bounds.outWidth}x${bounds.outHeight} -> inSampleSize=$sample, target=$target")
        return decode(BitmapFactory.Options().apply { inSampleSize = sample })
    }

    /**
     * Crops a bitmap into a circle at a FIXED edge length (for the notification icon).
     *
     * The size is a PARAMETER, not the source's own shortest edge: an avatar arrives at whatever
     * resolution its owner uploaded ([decodeSampled]), and taking the output size from the source
     * carried that resolution into a SECOND ARGB_8888 allocation. The centre square is scaled onto the
     * whole target.
     */
    fun circleCrop(src: Bitmap, target: Int): Bitmap {
        val edge = minOf(src.width, src.height)
        val output = Bitmap.createBitmap(target, target, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        // FILTER_BITMAP_FLAG is load-bearing now that the draw SCALES: without it the downscale is
        // nearest-neighbour and a face comes out visibly aliased.
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        canvas.drawCircle(target / 2f, target / 2f, target / 2f, paint)
        paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
        val left = (src.width - edge) / 2
        val top = (src.height - edge) / 2
        canvas.drawBitmap(src, Rect(left, top, left + edge, top + edge), Rect(0, 0, target, target), paint)
        src.recycle()
        return output
    }

    /**
     * The member's face from the mirrored file, circle-cropped at the icon size, or `null` when no
     * file is there or it cannot be decoded - NEVER a network call (the mail notice's rule). A
     * missing file is the caller's to say (once per reason, `MailWatchBridge.faceOf`): it is the usual
     * case for a member whose photo was never drawn on this device.
     */
    fun fromMirror(context: Context, memberId: String): Bitmap? {
        val file = cacheFile(context.filesDir, memberId)
        if (!file.isFile) return null
        val target = sizePx(context)
        return try {
            decodeSampled(target, quiet = true) { BitmapFactory.decodeFile(file.absolutePath, it) }
                ?.let { circleCrop(it, target) }
        } catch (e: OutOfMemoryError) {
            Log.e(TAG, "fromMirror: out of memory decoding a face - no icon") // log-safe: no content
            null
        }
    }
}
