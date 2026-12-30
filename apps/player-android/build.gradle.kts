plugins {
    id("com.android.application") version "9.5.3" apply false
    // Hold Kotlin below 2.5: the CodeQL extractor supports it up to 2.4.2x,
    // and AGP 9's built-in Kotlin takes its compiler version from these plugins.
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.21" apply false
    id("org.jetbrains.kotlin.plugin.serialization") version "2.4.21" apply false
    id("com.google.devtools.ksp") version "2.3.16" apply false
}

