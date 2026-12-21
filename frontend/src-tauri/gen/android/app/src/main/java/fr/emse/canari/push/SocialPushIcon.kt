package fr.emse.canari.push

/**
 * WHICH PICTURE A SOCIAL PUSH WEARS, as a pure function (owner, 2026-12-01).
 *
 * The server names the picture in the FCM data (`push-content.ts`, `PushIcon`): `iconMediaId` (an
 * association's logo), `iconUserId` (a person's face) or `iconSystem` = "1" (the PLATFORM). A push
 * naming none of them wears NO picture, and that is deliberate: an association without a logo and
 * an anonymous actor also send none, and a notice that looks written by Canari when an association
 * wrote it is a lie. The Canari mark is therefore drawn for [Kind.CANARI_MARK] ONLY, which needs
 * the explicit `iconSystem` flag - "no picture" never becomes the mark by default, and the
 * actor's NAME never decides it (a person named "Canari" is not the platform).
 *
 * Precedence is the server's: a logo, then a face, then the mark.
 */
object SocialPushIcon {
    enum class Kind { PUBLIC_MEDIA, USER_AVATAR, CANARI_MARK, NONE }

    fun decide(mediaId: String, userId: String, system: String): Kind = when {
        mediaId.isNotEmpty() -> Kind.PUBLIC_MEDIA
        userId.isNotEmpty() -> Kind.USER_AVATAR
        system == "1" -> Kind.CANARI_MARK
        else -> Kind.NONE
    }

    /**
     * The path of a public image by its TRUE NAME: `/api/media/public/<id>.webp`. A bare
     * `/api/media/public/<id>` is one distinct dynamic address per image for the host's crawl
     * protection; the suffix makes it a static one (the server redirects an older image that kept
     * another format). The twin of `withTrueImageName` in `frontend/src/lib/utils/apiUrl.ts`.
     */
    fun publicMediaPath(safeMediaId: String): String = "/api/media/public/$safeMediaId.webp"
}
