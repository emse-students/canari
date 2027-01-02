// THE ANDROID UNIT TESTS THAT NEED NOTHING FROM ANDROID.
//
// See `settings.gradle.kts` beside this file for why they are not in the app module any more.
// This is a plain Kotlin/JVM project on purpose: a JDK and this directory are the whole of what
// running it requires, which is what lets CI run it on every pull request that touches Android.
//
// THE TWO VERSIONS ARE PINNED TOGETHER AND MUST MOVE TOGETHER. The wrapper is Gradle 9.1.0, the
// same one `gen/android` uses, so a developer needs one Gradle in their cache rather than two -
// and the Kotlin plugin must be a release that supports it. Measured on 2026-09-10: Kotlin 2.0.21
// on a Gradle 9.3 daemon spends two minutes and then fails `:compileTestKotlin` with a bare
// "Internal compiler error", which names neither the version pair nor the file.

plugins {
    kotlin("jvm") version "2.5.0"
}

repositories {
    mavenCentral()
}

// THE APP'S OWN SOURCE, COMPILED HERE TOO - THIS IS WHAT STOPS THE SUITE TESTING A MIRROR.
//
// `fr.emse.canari.push` is the part of the FCM service that needs nothing from Android: the
// recovery ladder and the locality it branches on. Compiling it from the app tree rather than
// copying it means `PushDecryptLadderTest` fails when `CanariFirebaseMessagingService` changes,
// which a second description of the ladder could never do.
//
// **A FILE ADDED TO THAT PACKAGE WITH AN ANDROID IMPORT BREAKS THIS BUILD, AND THAT IS THE GUARD.**
// There is no Android classpath here; the refusal is immediate and names the file, where a silent
// exclusion would leave the ladder untested again with a green tick.
sourceSets {
    main {
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/push")
        // The right-edge back-gesture exclusion arithmetic, same rule: no Android import allowed.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/gesture")
        // Which launch link this process already acted on (recreated-activity replay), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/deeplink")
        // The ongoing-call service's transition table and output choice (WP-C-BG-A), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/call")
        // The parts an upload left with the phone, and what the server's answers mean (media-streaming-upload.md), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/upload")
        // The name a shared file is stored under (share into Canari), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/share")
        // The orientation modes the video and camera screens request (screen-orientation.md), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/orientation")
        // The camera's volume shutter and angle filter (screen-orientation.md), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/camera")
        // The keyboard announcement to the page (keyboard-and-send-motion.md), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/keyboard")
        // The notification channels' sound URIs, built by name and never by numeric id (sounds.md), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/sound")
        // The media volume the page is told, for the speaker glyph at volume 0 (video-player.md), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/volume")
        // The mail watch service's transition table and the new-mail notice's link allowlist (mail lot 4), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/mail")
        // The page-to-shell transport of the six chrome-and-call bridges (origin rule, wire format, shim script), same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/bridge")
        // A face's cache file stem and decode bound, shared by chat pushes and the new-mail notice, same rule.
        kotlin.srcDir("../gen/android/app/src/main/java/fr/emse/canari/avatar")
        // The generation guard of the launcher shortcuts' late icon upgrades (sharing.md), same rule.
        kotlin.srcDir("../plugins/tauri-plugin-gallery/android/src/main/java/pure")
        // The restore key's WebAuthn origin, pinned against the server's form (account-restore.md).
        kotlin.srcDir("../plugins/tauri-plugin-restore/android/src/main/java/pure")
        // Which installed browser hosts a Custom Tab (mobile.md), same rule.
        kotlin.srcDir("../plugins/tauri-plugin-customtabs/android/src/main/java/pure")
        // The offline recogniser's refusal mapping and language-pack rule (voice-transcription-native.md), same rule.
        kotlin.srcDir("../plugins/tauri-plugin-speech/android/src/main/java/pure")
        // Which callback of the biometric sheet answers the keystore read (a failed finger does not), same rule.
        kotlin.srcDir("../patches/tauri-plugin-keystore/android/src/main/java/pure")
    }
}

dependencies {
    // JUnit 4, because that is what the suite imports (`org.junit.Test`, `org.junit.Assert`) and
    // what the Android module it came from provided. Nothing here needs anything else.
    testImplementation("junit:junit:4.13.2")
    // The JSON reader the app gets from Android: for the shared contracts in `libs/contracts`
    // (`NotificationLevelGateTest` reads `mention-decision.cases.json`), and for the app source the
    // native mail watcher's rules are written in (`mail/NativeMailWatch.kt`, lot 4b) - so `main`.
    implementation("org.json:json:20261213")
}

kotlin {
    jvmToolchain(21)
}

tasks.test {
    useJUnit()
    testLogging {
        events("passed", "failed", "skipped")
    }
}
