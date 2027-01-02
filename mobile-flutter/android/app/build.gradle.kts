plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "com.momentum.mobile"
    compileSdk = 36
    ndkVersion = flutter.ndkVersion
    defaultConfig {
        applicationId = "com.momentum.mobile.flutterdev"
        minSdk = 24
        targetSdk = 36
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        // 安装包内没有测试配对入口；扫码始终经过桌面端的人工核对。
        buildConfigField("boolean", "QA_FIXTURES", "false")
        // The development package requires its own approval. Never inherit the production scene.
        resValue("string", "xiaomi_task_business",
            providers.gradleProperty("momentum.flutterdev.xiaomiTaskBusiness").orNull.orEmpty().trim())
    }
    buildFeatures {
        buildConfig = true
        resValues = true
    }
    buildTypes {
        release { signingConfig = signingConfigs.getByName("debug") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
kotlin {
    compilerOptions.jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
}
flutter { source = "../.." }

dependencies {
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.fragment:fragment-ktx:1.8.6")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("androidx.compose.runtime:runtime:1.7.6")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.google.zxing:core:3.5.3")
}
