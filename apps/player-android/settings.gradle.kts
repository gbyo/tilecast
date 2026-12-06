pluginManagement {
    // Resolve the pinned Kotlin plugins directly from their implementation
    // modules. The separate marker POMs have failed to resolve in clean CI
    // builds even when the implementation artifacts are available.
    resolutionStrategy {
        eachPlugin {
            val version = requested.version ?: return@eachPlugin
            when (requested.id.id) {
                "org.jetbrains.kotlin.plugin.compose" ->
                    useModule("org.jetbrains.kotlin:compose-compiler-gradle-plugin:$version")
                "org.jetbrains.kotlin.plugin.serialization" ->
                    useModule("org.jetbrains.kotlin:kotlin-serialization:$version")
            }
        }
    }
    repositories {
        mavenCentral()
        google()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // Kotlin component of rustls-platform-verifier (Android platform TLS
        // trust for Rust networking). Content-filtered to that group only.
        maven {
            url = uri("https://raw.githubusercontent.com/rustls/rustls-platform-verifier/maven-archive/android-release-support/maven/")
            content { includeGroup("org.rustls") }
        }
    }
}
rootProject.name = "TilecastPlayer"
include(":app")
