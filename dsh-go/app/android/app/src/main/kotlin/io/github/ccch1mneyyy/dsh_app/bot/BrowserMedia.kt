// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

/** A bounded, single forward byte range. Never copy arbitrary request headers. */
internal class BrowserMedia private constructor(private val first:Long, private val last:Long) {
    val header get()="bytes=$first-$last"
    fun validate(contentRange:String?,size:Int) {
        val fields=requireNotNull(reply.matchEntire(contentRange.orEmpty())).groupValues
        val end=fields[2].toLong()
        val total=fields[3].toLong()
        require(fields[1].toLong()==first && end in first..last && end<total && total<=MAX_FILE)
        require(end-first+1==size.toLong())
    }
    companion object {
        const val LIMIT=2L*1024*1024
        private const val MAX_FILE=16L*1024*1024
        private val request=Regex("bytes=([0-9]{1,9})-([0-9]{0,9})")
        private val reply=Regex("bytes ([0-9]{1,9})-([0-9]{1,9})/([0-9]{1,9})")
        fun parse(raw:String):BrowserMedia {
            val fields=requireNotNull(request.matchEntire(raw)).groupValues
            val start=fields[1].toLong()
            val end=fields[2].toLongOrNull() ?: MAX_FILE-1
            require(start<MAX_FILE && end>=start)
            return BrowserMedia(start,minOf(end,start+LIMIT-1,MAX_FILE-1))
        }
        fun video(mime:String)=mime=="video/webm" || mime=="video/mp4"
    }
}
