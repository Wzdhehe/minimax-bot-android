// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import io.github.ccch1mneyyy.dsh_app.model.PublicWeb
import java.net.URI
import java.net.URLDecoder
import okhttp3.HttpUrl.Companion.toHttpUrl

/** Validate the resolved URL again at every hop. DNS remains pinned to publicWebClient. */
internal object BrowserUrls {
    private val privateData = Regex(
        """[?&](token|access_token|auth|key|code|session|password|signature|api_key)=|bearer\s|[\\\p{Cc}\p{Cf}]""",
        RegexOption.IGNORE_CASE
    )
    fun check(url:String, origin:String):String {
        require(url.length <= 2048 && url.none { it=='\\' || it.isISOControl() })
        PublicWeb.publicText(url)
        val raw=url.substringBefore('#')
        require(PublicWeb.host(raw)==origin && raw.toHttpUrl().host==origin)
        val decoded=URLDecoder.decode(url,"UTF-8")
        require(!privateData.containsMatchIn(decoded))
        // A GET can have side effects too. Never follow known action routes.
        require(!Regex("""(?i)(?:^|[/&?=._-])(delete|logout|unsubscribe|purchase|submit|transfer|approve|confirm|send|remove)(?:$|[/&?=._-])|提交|购买|转账|删除|发送""").containsMatchIn(decoded))
        return url
    }
    fun fragment(url:String,origin:String) {
        check(url,origin)
        val path=url.removePrefix("https://$origin")
        require(path.matches(Regex("""/(?:docs|guide|help|wiki|about|news|articles|posts|feed|pages|results|more|list)(?:/[a-zA-Z0-9_.-]+)*/?(?:\?page=\d{1,5})?""")))
        require("//" !in path && ".." !in path &&
            !Regex("(?i)login|auth|captcha|password|checkout|payment|account|bank|token|secret|session|download|sign[-_]?in").containsMatchIn(path))
    }
    fun redirect(origin:String, from:String, location:String, hops:Int):String {
        require(hops in 0..4 && location.isNotBlank() && location.length<=2048 && '\\' !in location)
        val next=URI(check(from,origin)).resolve(location).toASCIIString()
        return check(next,origin)
    }
}

/** Bounded same-site history. Commit only after the final GET passed validation. */
internal class BrowserHistory {
    private val entries=mutableListOf<String>()
    private var index = -1
    fun target(action:String) = entries.getOrNull(index+offset(action))
    private fun offset(action:String) = when(action) {
        "back" -> -1
        "forward" -> 1
        "reload" -> 0
        else -> error("invalid_history_action")
    }
    fun commit(url:String, action:String) {
        if (action=="navigate") {
            while(entries.lastIndex>index) entries.removeAt(entries.lastIndex)
            if(entries.size==32) entries.removeAt(0)
            entries.add(url)
            index=entries.lastIndex
        } else {
            require(target(action)!=null)
            index+=offset(action)
            entries[index]=url
        }
    }
}
