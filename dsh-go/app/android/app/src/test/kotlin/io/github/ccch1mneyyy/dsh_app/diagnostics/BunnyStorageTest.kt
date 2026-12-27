// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.diagnostics

import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import org.junit.Assert.*
import org.junit.Test

class BunnyStorageTest {
    private val fs = object : StorageTree {
        override fun stat(path: Path): StorageStat {
            val a = Files.readAttributes(path,"unix:dev,ino,size,isDirectory,isRegularFile",NOFOLLOW_LINKS)
            return StorageStat(a["dev"] as Long,a["ino"] as Long,when {
                a["isDirectory"] == true -> 'd'
                a["isRegularFile"] == true -> 'f'
                else -> 'l'
            },a["size"] as Long,8L)
        }
        override fun children(path: Path, expected: StorageStat, visit: (Path) -> Boolean) {
            Files.newDirectoryStream(path).use { stream -> for (p in stream) if (!visit(p)) break }
        }
    }

    @Test fun privateNamesLinksAndSparseFiles() {
        val tmp = Files.createTempDirectory("storage-test")
        try {
            val root = Files.createDirectory(tmp.resolve("data"))
            fun file(name: String): Path {
                val p = root.resolve(name)
                Files.createDirectories(p.parent)
                return Files.write(p,byteArrayOf(1))
            }
            file("app_webview/secret-url")
            file("no_backup/ubuntu-v2/cache/secret-hash")
            file("no_backup/ubuntu-v2/cache/unpack-12.part")
            file("no_backup/v2/sqlite/backups/secret-user")
            val wal = file("no_backup/bunny/data/bunny.sqlite-wal")
            java.io.RandomAccessFile(wal.toFile(),"rw").use { it.setLength(1L shl 28) }
            Files.createLink(wal.resolveSibling("second-wal"),wal)
            val outside = Files.createDirectory(tmp.resolve("secret"))
            val data = Files.write(outside.resolve("secret-chat"),byteArrayOf(42))
            Files.createSymbolicLink(root.resolve("files"),outside)
            Files.createSymbolicLink(root.resolve("loop"),root)
            val scan = StorageAudit(fs,mapOf("secret-hash" to "ubuntuRoot")).scan(root)
            assertEquals(true,scan["complete"])
            assertEquals(2,scan["skipped"])
            assertEquals(1,scan["duplicates"])
            assertFalse(scan.toString().contains("secret"))
            assertFalse(scan.toString().contains(tmp.toString()))
            val groups = scan["groups"] as Map<*,*>
            for (key in listOf("webView","ubuntuRoot","ubuntuStaging","backups","wal"))
                assertEquals(1,(groups[key] as Map<*,*>)["files"])
            val row = groups["wal"] as Map<*,*>
            assertEquals(1L shl 28,row["logicalBytes"])
            assertEquals(4096L,row["allocatedBytes"])
            assertEquals(5,(scan["total"] as Map<*,*>)["files"])
            assertArrayEquals(byteArrayOf(42),Files.readAllBytes(data))
            assertEquals(false,StorageAudit(fs,limit=2).scan(root)["complete"])
            var time = 0L
            assertEquals(false,StorageAudit(fs,budgetMs=3,clock={time++}).scan(root)["complete"])
            assertEquals(1,StorageAudit(fs).scan(tmp.resolve("missing"))["errors"])
        } finally {
            Files.walk(tmp).use { it.sorted(Comparator.reverseOrder()).forEach(Files::delete) }
        }
    }
}
