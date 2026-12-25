import java.net.URI
import java.util.Base64
import java.util.Properties

plugins {
    id("com.android.application")
    id("com.google.gms.google-services")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val releasePropertiesFile = rootProject.file("key.properties")
val releaseProperties = Properties()
if (releasePropertiesFile.exists()) {
    releasePropertiesFile.inputStream().use { releaseProperties.load(it) }
}
if (gradle.startParameter.taskNames.any { it.contains("release", ignoreCase = true) }) {
    val apiBaseUrl = (findProperty("dart-defines") as? String).orEmpty()
        .split(',')
        .filter { it.isNotEmpty() }
        .map { String(Base64.getDecoder().decode(it), Charsets.UTF_8) }
        .lastOrNull { it.startsWith("API_BASE_URL=") }
        ?.substringAfter('=')
    val apiOrigin = apiBaseUrl?.let { runCatching { URI(it) }.getOrNull() }
    if (apiOrigin?.scheme != "https" || apiOrigin.host.isNullOrBlank() ||
        apiOrigin.rawUserInfo != null || apiOrigin.rawQuery != null ||
        apiOrigin.rawFragment != null || apiOrigin.rawPath !in listOf("", "/")
    ) {
        throw GradleException("Pass the HTTPS backend origin with --dart-define=API_BASE_URL=https://YOUR_BACKEND_HOST/.")
    }
    if (!releasePropertiesFile.exists()) {
        throw GradleException("Release signing is not configured. Create android/key.properties using your own keystore.")
    }
}

android {
    namespace = "com.example.crorebet_app"
    compileSdk = 37
    ndkVersion = flutter.ndkVersion

    compileOptions {
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.crorebet.play"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (releasePropertiesFile.exists()) {
            create("release") {
                keyAlias = releaseProperties["keyAlias"] as String?
                keyPassword = releaseProperties["keyPassword"] as String?
                storeFile = releaseProperties["storeFile"]?.let { file(it) }
                storePassword = releaseProperties["storePassword"] as String?
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release")
        }
    }
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
