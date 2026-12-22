package fr.emse.canari.avatar

/**
 * THE AVATAR ICON'S RULES, WITH NOTHING FROM ANDROID IN THEM, so `android-tests` runs them on a JVM
 * (`AvatarIconRulesTest`). Compiled by the JVM test project too: nothing here may import Android.
 *
 * Shared by the FCM service (a chat push's large icon) and the new-mail notice (the sender's Canari
 * face) through [fr.emse.canari.AvatarIcon].
 */

/**
 * The file stem of a user's face in the notification avatar cache: `avatar_<id>` with every char
 * outside `[a-zA-Z0-9_-]` replaced by `_` and the id cut at 40. The page writes the same name
 * (`avatar_cache_stem` in `commands/notifications.rs`; `avatarMirror.test.ts` holds the two
 * spellings together).
 */
fun avatarFileStem(userId: String): String {
    val safeId = userId.replace(Regex("[^a-zA-Z0-9_-]"), "_").take(40)
    return "avatar_$safeId"
}

/**
 * The `inSampleSize` that takes a decode of an image whose shortest edge is [shortest] down to the
 * smallest power of two still at or above [target] - the decoder honours powers of two only, and the
 * circle crop covers the remaining factor of under two. 1 for an image already at or under [target].
 */
fun iconSampleSize(shortest: Int, target: Int): Int {
    var sample = 1
    while (shortest / (sample * 2) >= target) sample *= 2
    return sample
}
