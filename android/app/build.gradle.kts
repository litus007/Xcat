import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Signatura de l'APK de release amb el keystore propi. Els valors no es posen al repo: es llegeixen de
// `android/keystore.properties` (ignorat per git) amb storeFile, storePassword, keyAlias i keyPassword.
// Sense aquest fitxer el release queda sense signar, com abans (el debug ja és instal·lable).
val keystoreProperties = Properties()
val keystoreFile = rootProject.file("keystore.properties")
val hasKeystore = keystoreFile.isFile
if (hasKeystore) FileInputStream(keystoreFile).use { keystoreProperties.load(it) }

android {
    namespace = "cat.xcloud"
    compileSdk = 34

    defaultConfig {
        applicationId = "cat.xcloud.catala"
        minSdk = 26
        targetSdk = 34
        versionCode = 4
        versionName = "1.3.0"
    }

    // BuildConfig.DEBUG: la depuració del WebView només s'activa a les compilacions de debug
    buildFeatures { buildConfig = true }

    signingConfigs {
        if (hasKeystore) {
            create("release") {
                storeFile = rootProject.file(keystoreProperties.getProperty("storeFile") ?: "release.keystore")
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Signa'l amb el keystore propi si hi és; si no, queda sense signar
            if (hasKeystore) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.11.0")
}

// Copia l'script compilat (dist/xcloud-catala.user.js) als assets de l'app
val copyUserScript by tasks.registering(Copy::class) {
    from(rootProject.file("../dist/xcloud-catala.user.js"))
    // Pàgina d'espectador del repetidor (la mateixa que fa servir el relé del PC)
    from(rootProject.file("../relay/viewer.html")) { rename { "relay-viewer.html" } }
    into(layout.projectDirectory.dir("src/main/assets"))
}
tasks.matching { it.name == "preBuild" }.configureEach { dependsOn(copyUserScript) }
