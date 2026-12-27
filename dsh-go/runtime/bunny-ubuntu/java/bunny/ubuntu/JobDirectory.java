// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import java.io.IOException;
import java.nio.channels.*;
import java.nio.file.*;

/** Keep the lock through boot. Process death releases it even when finally never runs. */
final class JobDirectory implements AutoCloseable {
    private final Path dir;
    private final FileChannel channel;
    private final FileLock lock;

    private JobDirectory(Path dir) throws IOException {
        this.dir=dir;
        channel=FileChannel.open(dir.resolve(".lease"), StandardOpenOption.CREATE,
            StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS);
        try {
            lock=channel.tryLock();
            if(lock==null) throw new IOException("busy_job");
        } catch(IOException | RuntimeException e) {
            channel.close();
            throw e;
        }
    }

    static synchronized JobDirectory create(Path jobs) throws IOException {
        return new JobDirectory(Files.createTempDirectory(Cache.directory(jobs),"task-"));
    }

    static synchronized void recover(Path jobs) throws IOException {
        if(!Files.isDirectory(jobs,LinkOption.NOFOLLOW_LINKS)) throw new IOException("unsafe_directory");
        try(DirectoryStream<Path> dirs=Files.newDirectoryStream(jobs,"task-*")) {
            for(Path dir:dirs) {
                if(!Files.isDirectory(dir,LinkOption.NOFOLLOW_LINKS)) continue;
                // Only remove the two known files. Never recurse or follow links.
                try(JobDirectory stale=new JobDirectory(dir)) {
                    // close() performs the same cleanup as a normal boot.
                } catch(OverlappingFileLockException | NoSuchFileException active) {
                    continue;
                }
            }
        }
    }

    Path initrd() { return dir.resolve("initrd"); }

    @Override public void close() throws IOException {
        synchronized(JobDirectory.class) {
            try {
                Files.deleteIfExists(initrd());
                Files.deleteIfExists(dir.resolve(".lease"));
                Files.deleteIfExists(dir);
            } finally {
                try { lock.release(); } finally { channel.close(); }
            }
        }
    }
}
