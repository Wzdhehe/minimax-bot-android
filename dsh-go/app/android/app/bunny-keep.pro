# SPDX-License-Identifier: AGPL-3.0-only
# Local R8 qualification only. Do not optimize across IPC or JNI boundaries.
-dontoptimize
-keepattributes Signature,InnerClasses,EnclosingMethod,*Annotation*
-keep class io.flutter.plugins.GeneratedPluginRegistrant { *; }
-keep class io.github.ccch1mneyyy.dsh_app.runtime.BunnyWakeWorker { *; }
-keep class io.github.ccch1mneyyy.dsh_app.runtime.BunnyWakeReceiver { *; }
-keep class io.github.ccch1mneyyy.dsh_app.bot.BunnyPhoneService { *; }
-keepclasseswithmembernames,includedescriptorclasses class * {
    native <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
