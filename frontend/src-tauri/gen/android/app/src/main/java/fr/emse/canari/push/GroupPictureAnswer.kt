package fr.emse.canari.push

/**
 * THE GROUP PICTURE A BACKGROUND JOIN IS TOLD (chat catch-up, 2026-12-24).
 *
 * A group the background engine joins while the app is closed was titled with initials in its
 * notifications until the app was opened: the native side never read a group's `imageMediaId`, and
 * the page states it only when it runs (`groupPicturesNative.ts`). `POST mls/push/membership-active`,
 * which the join already calls under the PushSecret to promote the seat, now answers the group's
 * public picture id beside `status`; the caller keeps it in the same store the page fills
 * (`GroupPictures`) and prefetches the bytes, so the NEXT banner of that group carries the picture.
 *
 * THE ID IS UNTRUSTED TEXT that is later concatenated into one public-media route, so only the
 * shape a media id has is accepted ([ID_SHAPE]); anything else is dropped and named, never repaired.
 * The id travels over the app's own HTTPS answer, never through the FCM payload, which Google carries.
 *
 * Compiled by the JVM test project too, so nothing here may import Android.
 */
object GroupPictureAnswer {

    /**
     * A media id as the server stores one: `setGroupImage` accepts only `^[a-zA-Z0-9_-]{1,128}package fr.emse.canari.push

/**
 * THE GROUP PICTURE A BACKGROUND JOIN IS TOLD (chat catch-up, 2026-12-24).
 *
 * A group the background engine joins while the app is closed was titled with initials in its
 * notifications until the app was opened: the native side never read a group's `imageMediaId`, and
 * the page states it only when it runs (`groupPicturesNative.ts`). `POST mls/push/membership-active`,
 * which the join already calls under the PushSecret to promote the seat, now answers the group's
 * public picture id beside `status`; the caller keeps it in the same store the page fills
 * (`GroupPictures`) and prefetches the bytes, so the NEXT banner of that group carries the picture.
 *
 * THE ID IS UNTRUSTED TEXT that is later concatenated into one public-media route, so only the
 * shape a media id has is accepted ([ID_SHAPE]); anything else is dropped and named, never repaired.
 * The id travels over the app's own HTTPS answer, never through the FCM payload, which Google carries.
 *
 * Compiled by the JVM test project too, so nothing here may import Android.
 */
object GroupPictureAnswer {


     * (`groups.controller.ts`). No `.` is allowed, so `.` and `..` can never be an id either.
     */
    private val ID_SHAPE = Regex("^[A-Za-z0-9_-]{1,128}$")

    /** What the answer said about the picture. */
    sealed class Verdict {
        /** The group's picture, to keep and prefetch. */
        data class Picture(val mediaId: String) : Verdict()
        /** The answer states no picture: the group has none, or the server predates the field. */
        object None : Verdict()
        /** The answer named something that is not a media id; [shape] says what, without echoing it. */
        data class Refused(val shape: String) : Verdict()
    }

    /**
     * @param raw the answer's `imageMediaId` as read (null when absent or JSON null, empty when blank)
     */
    fun read(raw: String?): Verdict = when {
        raw == null || raw.isEmpty() -> Verdict.None
        ID_SHAPE.matches(raw) -> Verdict.Picture(raw)
        else -> Verdict.Refused("length=${raw.length}")
    }
}
