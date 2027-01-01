# SPDX-License-Identifier: AGPL-3.0-only
# Manifest components are also looked up by their persisted Android component
# names (accessibility settings, launcher aliases and pending intents).
-keepnames class io.github.ccch1mneyyy.dsh_app.bot.BunnyPhoneService
-keepnames class io.github.ccch1mneyyy.dsh_app.bot.SkydiveMicService
-keepnames class io.github.ccch1mneyyy.dsh_app.bot.duplex.engine.DuplexService
-keepnames class io.github.ccch1mneyyy.dsh_app.runtime.BunnyWakeReceiver
-keepnames class io.github.ccch1mneyyy.dsh_app.runtime.BotRuntimeService
-keepnames class io.github.ccch1mneyyy.dsh_app.runtime.IsolatedBotService
-keepnames class io.github.ccch1mneyyy.dsh_app.accounts.McpCallbackActivity

# Room 2.6.1 builds the WorkManager database name at runtime, then calls
# getDeclaredConstructor(). R8 full mode can keep the class without its constructor.
-keep class androidx.work.impl.WorkDatabase_Impl {
    public <init>();
}

# ML Kit discovers these classes through manifest metadata during process startup.
-keep class com.google.mlkit.common.internal.CommonComponentRegistrar {
    public <init>();
}
-keep class com.google.mlkit.vision.common.internal.VisionCommonRegistrar {
    public <init>();
}
-keep class com.google.mlkit.vision.text.internal.TextRegistrar {
    public <init>();
}
