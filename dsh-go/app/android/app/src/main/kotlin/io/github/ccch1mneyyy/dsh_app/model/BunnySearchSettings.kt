// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.model

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.util.UUID

/** Shared by the app UI and the native owner, never the isolated worker. */
internal object BunnySearchSettings {
    private fun storage(context: Context) = AtomicFile(File(context.noBackupFilesDir,"bunny-search-v1"))

    @Synchronized fun read(context: Context): SearchEndpoint? {
        val file = storage(context)
        if (!file.baseFile.exists()) return null
        val lines = file.readFully().decodeToString().split('\n')
        require(lines.size == 2)
        return SearchEndpoint(lines[0],lines[1])
    }

    @Synchronized fun write(context: Context, input: String) {
        val file = storage(context)
        val host = input.trim().lowercase()
        if (host.isEmpty()) {
            file.delete()
            check(!file.baseFile.exists())
            return
        }
        val revision = UUID.randomUUID().toString().replace("-","") + UUID.randomUUID().toString().replace("-","")
        val endpoint = SearchEndpoint(host,revision)
        val out = file.startWrite()
        try {
            out.write((endpoint.host+"\n"+endpoint.version).toByteArray())
            file.finishWrite(out)
        } catch (failure: Exception) {
            file.failWrite(out)
            throw failure
        }
        check(read(context)?.version==revision)
    }
}
