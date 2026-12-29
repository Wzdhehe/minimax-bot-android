package android.content.res

import java.util.Locale

class LocaleList(private val values: List<Locale>) {
    operator fun get(index: Int): Locale = values[index]
}

class Configuration {
    var locales: LocaleList = LocaleList(listOf(Locale.SIMPLIFIED_CHINESE))
}

class Resources {
    val configuration: Configuration = Configuration()
}
