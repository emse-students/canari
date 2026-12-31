import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.google.gms.google-services")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 36
    namespace = "fr.emse.canari"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "fr.emse.canari"
        minSdk = 28
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
        // Empty in release: the mail bridge listens to the app's own origin only (`mailBridgeOrigins`).
        buildConfigField("String", "MAIL_DEV_HOST", "\"\"")
        // MEASUREMENT BUILD ONLY (`CANARI_TURN_LEGACY=1`): the turn's size reports go through the old
        // `canariTurn` JavaScript interface, to compare its medians with the message port's on one device.
        buildConfigField("boolean", "TURN_LEGACY", if (providers.environmentVariable("CANARI_TURN_LEGACY").orNull == "1") "true" else "false")
    }

    signingConfigs {
        create("release") {
            val keystorePropertiesFile = rootProject.file("keystore.properties")
            val keystoreProperties = Properties()
            if (keystorePropertiesFile.exists()) {
                keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
            }

            keyAlias = keystoreProperties["keyAlias"] as String?
            keyPassword = (keystoreProperties["keyPassword"] ?: keystoreProperties["password"]) as String?
            storeFile = if (keystoreProperties["storeFile"] != null) rootProject.file(keystoreProperties["storeFile"] as String) else null
            storePassword = (keystoreProperties["storePassword"] ?: keystoreProperties["password"]) as String?
        }
    }

    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            // The dev server's host when a phone loads it over the network (`TAURI_DEV_HOST`, vite's
            // `server.host`): the mail bridge listens to it in debug only (`mailBridgeOrigins`).
            buildConfigField("String", "MAIL_DEV_HOST", "\"" + (System.getenv("TAURI_DEV_HOST") ?: "").replace("\"", "") + "\"")
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            isMinifyEnabled = true
            // Without this, R8 keeps EVERY resource, and therefore every class reachable from one -
            // which is how an unused UI library stayed in the DEX. `gradle.properties` already sets
            // `android.r8.optimizedResourceShrinking=true`, which did nothing at all while the
            // shrinker itself was off. The notification sounds are referenced BY NAME only (a channel
            // sound URI, `ChannelSound.uri`), never through `R.raw`, so `res/raw/keep.xml` keeps the
            // `canari_*` files deterministically and `notificationChannels.test.ts` asserts it
            // (nor is there any `R.layout` reference - `activity_main.xml` says so itself).
            isShrinkResources = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
            signingConfig = signingConfigs.getByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    kotlinOptions {
        jvmTarget = "11"
    }
    buildFeatures {
        buildConfig = true
    }
    lint {
        // Disable the vital-lint release gate to work around a crash in the Kotlin
        // lint analyzer (KotlinScriptUClass / findFirCompiledSymbol) that is a bug
        // in the Android Gradle Plugin, not in our code.
        checkReleaseBuilds = false
        // THE SAME CRASH HIT `lintUniversalDebug` (found 2026-10-20, reproduced 2026-12-27 on AGP 9.0.1):
        // the frame under `UastGradleVisitor.visitBuildScript` is lint reading a `.gradle.kts` script,
        // which it does for ANY enabled check whose scope includes Gradle files (disabling every
        // GradleDetector id still crashed: other checks carry that scope). So lint runs a `checkOnly`
        // set, chosen for what breaks on a device and NONE of which reads a build script. A check
        // added here must be tried with `./gradlew :app:lintUniversalDebug` first; the dependency and
        // plugin-version checks stay with Dependabot. An error fails the build (`compile-android-app`
        // in ci.yml runs it), a warning is only reported.
        abortOnError = true
        checkOnly += setOf(
            "NewApi", "InlinedApi", "MissingPermission", "ExportedReceiver", "ExportedService",
            "UnsafeProtectedBroadcastReceiver", "UnspecifiedImmutableFlag", "MissingTranslation",
            "ExtraTranslation", "StringFormatInvalid", "StringFormatCount", "WrongConstant", "Range",
            "MissingClass", "ForegroundServiceType", "ScheduleExactAlarm", "SpecifyJobSchedulerIdRange",
            "ExportedContentProvider", "UnsafeIntentLaunch", "SetJavaScriptEnabled", "AddJavascriptInterface",
            "JavascriptInterface", "TrustAllX509TrustManager", "HardcodedDebugMode",
            "MutableImplicitPendingIntent", "MissingSuperCall", "ProtectedPermissions",
        )
    }
}

rust {
    rootDirRel = "../../../"
}

/**
 * `com.google.android.material` is dead weight, and excluding it is an assertion, not a workaround.
 *
 * Eight modules declare it - six Tauri plugins from the cargo registry plus the two local patched
 * ones - all from the plugin template, and NOT ONE Kotlin file in any of them, or in this app,
 * names a class from it. Its only real use here was the `Theme.MaterialComponents` parent in
 * `res/values/themes.xml`, now `Theme.AppCompat`. So dropping our own `implementation` line alone
 * would not have removed the library: Gradle would simply have resolved the plugins' 1.7.0 and
 * kept it, `MaterialDatePicker` included - the class Google Play reports a deprecated
 * `Window.setStatusBarColor` call from. The exclusion is what actually takes it out of the APK.
 *
 * IT TOOK MORE THAN THE LIBRARY, AND THE ASSERTION ABOVE COULD NOT SEE IT. Excluding a module also
 * drops whatever only that module contributed, and `material:1.7.0` was the single path to
 * `androidx.coordinatorlayout` - which no Kotlin file names, so the source-level check passed, and
 * which `app.tauri.biometric`'s `auth_activity.xml` inflates as its root view. Measured on a Pixel
 * 6a on 2026-08-28: zero occurrences of `coordinatorlayout` across all twelve dex files, and every
 * biometric call ended in `FATAL EXCEPTION: main / ClassNotFoundException` that killed the process -
 * which is how a revoked phone kept its conversations. The dependency below puts the class back
 * WITHOUT the library, and is declared rather than the exclusion lifted because the exclusion's own
 * reason still holds.
 */
configurations.configureEach {
    exclude(group = "com.google.android.material", module = "material")
}

dependencies {
    // The root view of `app.tauri.biometric`'s `auth_activity.xml`, and the ONLY class the biometric
    // plugin needs out of the `material` graph excluded above. A layout is a reference no source
    // grep sees, which is why this is an explicit dependency and not a transitive one.
    implementation("androidx.coordinatorlayout:coordinatorlayout:1.4.0")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("com.google.firebase:firebase-messaging-ktx:24.1.2")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")