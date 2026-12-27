import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.Properties

import java.util.Base64

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val keyProps = Properties().apply {
    rootProject.file("key.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

// The Bot product never launches the same-UID DSH/PRoot runtime. Its Node VM
// and code assets are assembled explicitly for the selected Android ABI.
val mobileTooling = rootProject.file("../../tooling/mobile-runtime-bundle")
// Flutter passes each --dart-define as one base64 value. Use the same switch for both halves.
val bunnyDefines = providers.gradleProperty("dart-defines").orNull.orEmpty().split(",")
    .filter { it.isNotEmpty() }
    .map { Base64.getDecoder().decode(it).toString(Charsets.UTF_8) }
    .filter { it.substringBefore('=') == "BUNNY_PREVIEW" }
require(bunnyDefines.size <= 1 && bunnyDefines.all { it in setOf("BUNNY_PREVIEW=true", "BUNNY_PREVIEW=false") }) {
    "Pass a single boolean BUNNY_PREVIEW define"
}
val bunnyPreview = bunnyDefines.singleOrNull() == "BUNNY_PREVIEW=true"
val singlePreview = bunnyPreview && providers.gradleProperty("bunnySingleArm64").orNull == "true"
val previewMode = providers.gradleProperty("bunnyBuildMode").orElse("debug").get()
require(previewMode == "debug" || (singlePreview && previewMode in setOf("profile", "release")))
val previewVariant = "arm64" + previewMode.replaceFirstChar { it.uppercase() }
// Local qualification only. The signed workflow does not accept shrink flags.
val shrinkStage = providers.gradleProperty("bunnyShrinkStage").orElse("off").get()
require(shrinkStage == "off" || (singlePreview && previewMode == "release" &&
    shrinkStage in setOf("code", "obfuscate", "resources") &&
    System.getenv("GITHUB_ACTIONS") != "true" && providers.gradleProperty("shrink").orNull != "false"))
val mobileProducts = File(mobileTooling, if (bunnyPreview) "build/bunny-preview" else "build/product")

// Optional, pre-reviewed local staging only. No network work in Gradle.
val ubuntuModule = rootProject.file("../../runtime/bunny-ubuntu")
// A fully staged standard bundle is picked up without per-machine Gradle flags.
// Required builds wire the standard path even when absent, so preflight fails closed.
val ubuntuStandard = File(mobileTooling, "build/bunny-ubuntu/arm64-v8a")
val ubuntuMode = providers.gradleProperty("bunnyUbuntuMode").orElse("auto").get()
val ubuntuExplicit = providers.gradleProperty("bunnyUbuntuBundle").orNull
    ?.takeIf { it.isNotBlank() }?.let { rootProject.file(it) }
val ubuntuBundle: File? = when {
    !bunnyPreview || ubuntuMode == "off" -> null
    ubuntuMode !in setOf("auto", "required") -> error("Unknown bunnyUbuntuMode")
    ubuntuExplicit != null -> ubuntuExplicit
    ubuntuMode == "required" || ubuntuStandard.exists() -> ubuntuStandard
    else -> null
}

// versionCode is the build minute, same encoding as tooling/build_number.py:
// (year - 2026) * 10^8 + MMDDhhmm at UTC+8. tooling/build-apk.sh passes it as
// --build-number; this covers builds that skip the script (flutter run, the
// IDE), where pubspec's `+1` placeholder would be a downgrade and make
// `flutter run` uninstall the installed app, data included.
fun buildMinuteVersionCode(): Int {
    val t = OffsetDateTime.now(ZoneOffset.ofHours(8))
    return (t.year - 2026) * 100_000_000 + t.monthValue * 1_000_000 + t.dayOfMonth * 10_000 + t.hour * 100 + t.minute
}

android {
    namespace = "io.github.ccch1mneyyy.dsh_app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = "27.3.13750724"

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures { buildConfig = true }
    defaultConfig {
        buildConfigField("boolean", "BUNNY_RELEASE", (singlePreview && previewMode == "release").toString())
        // Install the Bot product alongside upstream DSH without overwriting
        // its app data. The namespace stays stable for existing JNI bindings.
        applicationId = if (bunnyPreview) "io.github.ccch1mneyyy.dsh_app.bunny.preview" else "io.github.ccch1mneyyy.dsh_app.mbot"
        manifestPlaceholders["runtimeAppLabel"] = if (bunnyPreview) "Bunny Preview" else "MiniMax Bot"
        // java.nio.file (symlinks while unpacking the rootfs) needs API 26.
        minSdk = 26
        manifestPlaceholders["ubuntuEnabled"] = "false"
        proguardFiles(File(ubuntuModule, "android/consumer-rules.pro"))
        // Bot-only fork: comply with the current Play target API requirement.
        // Do not bypass Android's exec restrictions with the legacy DSH target.
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        externalNativeBuild.cmake.arguments += "-DANDROID_STL=c++_static"
        versionCode = flutter.versionCode.takeIf { it > 1 } ?: buildMinuteVersionCode()
        versionName = flutter.versionName
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    flavorDimensions += "abi"
    productFlavors {
        create("arm64") {
            dimension = "abi"
            ndk { abiFilters += "arm64-v8a" }
            manifestPlaceholders["ubuntuEnabled"] = (ubuntuBundle != null).toString()
            externalNativeBuild.cmake.arguments += "-DBUNNY_UBUNTU=" + if (ubuntuBundle != null) "ON" else "OFF"
        }
        create("x64") {
            dimension = "abi"
            ndk { abiFilters += "x86_64" }
        }
    }

    sourceSets {
        getByName("main").java.srcDirs(File(ubuntuModule, "java"), File(ubuntuModule, "client"),
            File(ubuntuModule, "android"))
        // Overlay all launcher aliases and system splash resources only for the preview.
        if (bunnyPreview) getByName(previewMode).apply {
            res.srcDir("src/bunny/res")
            manifest.srcFile("src/bunny/AndroidManifest.xml")
            assets.srcDir("src/bunny/assets")
        }
        getByName("arm64") {
            ubuntuBundle?.let {
                assets.srcDir(File(it, "boot/assets"))
                jniLibs.srcDir(File(it, "engine/jniLibs"))
            }
            assets.srcDir(File(mobileProducts, "arm64-v8a/assets"))
            jniLibs.srcDir(File(mobileProducts, "arm64-v8a/jniLibs"))
        }
        getByName("x64") {
            assets.srcDir(File(mobileProducts, "x86_64/assets"))
            jniLibs.srcDir(File(mobileProducts, "x86_64/jniLibs"))
        }
    }

    packaging {
        // Independent Android UIDs cannot read Main's extracted native
        // directory. Map uncompressed libraries directly from the signed APK.
        jniLibs {
            useLegacyPackaging = false
            if (ubuntuBundle != null) keepDebugSymbols += listOf("**/libbunny-qemu.so", "**/libbunny_vm_bridge.so", "**/libu??.so")
            keepDebugSymbols += listOf("**/libnode.so", "**/libmbot_node_runtime.so", "**/libmbot_sqlite_probe.so", "**/libmbot_sqlite_backup.so", "**/libc++_shared.so")
        }
    }

    androidResources {
        noCompress += listOf("gz", "xz", "zst", "tar")
    }

    signingConfigs {
        if (!keyProps.isEmpty) {
            create("release") {
                storeFile = keyProps.getProperty("storeFile")?.let { file(it) }
                storePassword = keyProps.getProperty("storePassword")
                keyAlias = keyProps.getProperty("keyAlias")
                keyPassword = keyProps.getProperty("keyPassword")
                // All three schemes: AGP drops v1 for minSdk 24+, but some installers and
                // security scanners on Chinese ROMs still read the JAR signature.
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            // Keep legacy Bot behavior. Preview is signed outside Gradle.
            signingConfig = if (bunnyPreview) null else
                signingConfigs.getByName(if (keyProps.isEmpty) "debug" else "release")
            // Ours on top of Flutter's: phone control's privileged process and
            // its TLS libraries are reached by class name (see the file).
            proguardFiles("proguard-rules.pro")
            if (bunnyPreview) {
                // Flutter enables both by default. Qualify AOT independently first.
                isShrinkResources = shrinkStage == "resources"
                isMinifyEnabled = shrinkStage != "off"
                isDebuggable = false
                if (isMinifyEnabled) {
                    proguardFiles("bunny-keep.pro")
                    if (shrinkStage == "code") proguardFiles("bunny-no-obfuscation.pro")
                }
            }
        }
        if (bunnyPreview) getByName("profile") {
            isDebuggable = true
            signingConfig = signingConfigs.getByName("debug")
        }
    }
}

// Keep unrelated variants out of AGP's native dependency graph for the single APK.
// All existing staging and pre-build checks still apply to the selected variant.
if (singlePreview) {
    require(ubuntuMode == "required" && ubuntuBundle != null)
    androidComponents.beforeVariants(androidComponents.selector().all()) { variant ->
        if (variant.name != previewVariant) variant.enable = false
    }
}

ubuntuBundle?.let { bundle ->
    val checkUbuntu = tasks.register<Exec>("verifyUbuntuBundle") {
        workingDir(ubuntuModule)
        commandLine(providers.gradleProperty("mbotPython").orElse("python3").get(),
            "-B", "verify_bundle.py", File(bundle,"boot").absolutePath, File(bundle,"engine").absolutePath)
    }
    tasks.configureEach { if (name in setOf("preArm64DebugBuild", "preArm64ProfileBuild", "preArm64ReleaseBuild")) dependsOn(checkUbuntu) }
}

// A missing or stale product assembly is a build failure, not an apparently
// successful APK which can only display an unavailable-engine screen.
for ((flavor, abi) in listOf("X64" to "x86_64", "Arm64" to "arm64-v8a")) {
    val verifier = tasks.register<Exec>("verify${flavor}BotProduct") {
        workingDir(mobileTooling)
        val python = providers.gradleProperty("mbotPython").orElse(
            if (System.getProperty("os.name").startsWith("Windows")) "python" else "python3")
        commandLine(python.get(), File(mobileTooling, "prepare-product.py").absolutePath,
            "--verify-only", "--abi", abi)
        if (bunnyPreview) args("--bunny-preview", "--output", File(mobileProducts, abi).absolutePath)
    }
    tasks.configureEach {
        if (name.startsWith("pre${flavor}") && name.endsWith("Build")) {
            dependsOn(verifier)
            if (bunnyPreview && name in setOf("pre${flavor}DebugBuild", "pre${flavor}ProfileBuild", "pre${flavor}ReleaseBuild") &&
                name != "pre${previewVariant.replaceFirstChar { it.uppercase() }}Build" &&
                !(name == "preX64DebugBuild" && !singlePreview)) {
                doFirst { error("Unexpected Bunny Preview variant") }
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    implementation("androidx.work:work-runtime:2.10.1")
    testImplementation("junit:junit:4.13.2")
    // JVM broker tests use real JSON; production uses Android's org.json.
    testImplementation("org.json:json:20240303")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")

    // .tar.xz support for the rootfs bundle.
    implementation("org.tukaani:xz:1.10")
    // Apache-2.0: native-only streaming HTTPS with socket-level cancellation.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.zxing:core:3.5.3")

    // 不打扰模式 (phone/background): a shell-uid privileged display via Shizuku or self-ADB.
    implementation("dev.rikka.shizuku:api:13.1.5")       // MIT
    implementation("dev.rikka.shizuku:provider:13.1.5")  // MIT
    implementation("com.github.MuntashirAkon:libadb-android:3.1.1") // used under its Apache-2.0 option; pulls in spake2-android (LGPL-3.0)
    implementation("org.conscrypt:conscrypt-android:2.8.0")         // Apache-2.0: libadb TLS/pairing
    // MIT: self-signed adb client cert. The same jdk15to18 family libadb-android
    // pulls in (bcprov-jdk15to18:1.81); adding jdk18on next to it duplicates every class.
    implementation("org.bouncycastle:bcpkix-jdk15to18:1.81")
    implementation("androidx.webkit:webkit:1.15.0") // Apache-2.0: web islands' force dark (webview_flutter's own version)
}
