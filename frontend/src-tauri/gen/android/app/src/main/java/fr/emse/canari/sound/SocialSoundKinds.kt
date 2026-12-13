package fr.emse.canari.sound

/**
 * Which house sound a social push has, decided from what the push carries (no Android import,
 * compiled by `android-tests` too). The service maps a [Kind] to its channel; a channel's sound is
 * immutable, so the sound IS the channel.
 *
 * The key lists are mirrored by `POST_SOUND_CONTENT_KEYS` and `SOCIAL_SOUND_CONTENT_KEYS` in
 * `apps/chat-delivery-service/src/services/push-payload.ts` (the iPhone's APNs sound) and by the
 * `houseSound` choice in `canari_push.mm`; `iosNotificationSounds.test.ts` holds the three together
 * (owner, 2026-12-13, docs/wiki/decisions/2026-12-13/house-sounds-chosen.md).
 */
object SocialSoundKinds {
    /** A new post or repost: the "post" song. */
    val POST: Set<String> = setOf(
        "social_association_post",
        "social_followed_post",
        "social_association_repost",
        "social_member_repost",
    )

    /** A reaction to a post, a follow request or its acceptance, a campus trend: the "social" pips. */
    val ENGAGEMENT: Set<String> = setOf(
        "social_reaction",
        "social_friend_reaction",
        "social_follow_request",
        "social_follow_accepted",
        "social_campus_trend",
        "social_campus_trend_photo",
        "social_campus_trend_video",
    )

    enum class Kind { FORM, COMMENT, POST, ENGAGEMENT, SILENT }

    /** The kind of a social push; a form notice and a comment win over the content keys. */
    fun kindOf(msgType: String?, commentId: String?, contentKey: String?): Kind = when {
        msgType == "form_reminder" -> Kind.FORM
        !commentId.isNullOrEmpty() -> Kind.COMMENT
        contentKey in POST -> Kind.POST
        contentKey in ENGAGEMENT -> Kind.ENGAGEMENT
        else -> Kind.SILENT
    }
}
