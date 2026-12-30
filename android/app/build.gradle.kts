plugins {
    id("com.android.application") version "9.5.3"
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.21"
}

android {
    namespace = "com.momentum.mobile"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.momentum.mobile"
        minSdk = 24
        targetSdk = 35
        buildConfigField("boolean", "QA_FIXTURES", "false")
        testInstrumentationRunner = "com.momentum.mobile.UpdateChecks"
        versionCode = providers.gradleProperty("mobileVersionCode").orNull?.toInt() ?: 1
        versionName = groovy.json.JsonSlurper().parse(rootProject.file("../package.json"))
            .let { (it as Map<*, *>)["version"] as String }
        // Supply the approved scene identifier only for a registered application ID.
        resValue("string", "xiaomi_task_business",
            providers.gradleProperty("momentum.xiaomiTaskBusiness").orNull.orEmpty().trim())
    }
    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            // 示例项目与一次性测试配对入口只编给隔离模拟器，普通调试安装也使用真实工作区。
            if (providers.gradleProperty("momentumQaFixtures").orNull == "true")
                buildConfigField("boolean", "QA_FIXTURES", "true")
        }
    }
    buildFeatures { compose = true; resValues = true; buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.google.zxing:core:3.5.3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("androidx.core:core:1.17.0")
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    // 此版本使用 compileSdk 36，原生组件在 API 24 也可用。
    implementation("top.yukonga.miuix.kmp:miuix:0.8.8")
    testImplementation("junit:junit:4.13.2")
}
