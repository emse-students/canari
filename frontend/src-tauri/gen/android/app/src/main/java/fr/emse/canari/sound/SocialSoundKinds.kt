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

    /** Where a new channel's importance is inherited from: what its notices rode before 2026-12-13. */
    fun importanceSourceId(channelId: String): String = when (channelId) {
        "canari_posts", "canari_engagement" -> "canari_social"
        else -> "canari_messages_v3" // device and sync notices rode the messages channel
    }

    /** IMPORTANCE_DEFAULT for the two social channels, IMPORTANCE_HIGH (like messages) for device and sync. */
    fun defaultImportance(channelId: String): Int = when (channelId) {
        "canari_posts", "canari_engagement" -> 3
        else -> 4
    }

    /**
     * The importance a new channel starts with: the user's own on the channel its notices rode before
     * ([importanceSourceId]), else [defaultImportance]. Muting social therefore never hides the
     * new-device security notice or the pending-send nudge, which were never social.
     * [oldOf] gives (importance, hasUserSetImportance or null) of a channel id, or null if absent.
     */
    fun importanceFor(channelId: String, oldOf: (String) -> Pair<Int, Boolean?>?): Int {
        val old = oldOf(importanceSourceId(channelId))
        return ChannelSound.carriedImportance(defaultImportance(channelId), old?.first, old?.second)
    }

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
