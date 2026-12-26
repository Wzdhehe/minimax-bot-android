// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import java.io.RandomAccessFile;
import java.nio.file.*;
import java.util.List;

/** Optional upper-bound test with no host-side copy of the complete fixture. */
public final class LargeInput {
    public static void main(String[] args) throws Exception {
        Path dir=Path.of(args[0]), jobs=dir.resolve("jobs");
        Smoke.cache=new Cache(dir.resolve("cache"));
        var kernel=Smoke.install(dir.resolve("boot/Image"));
        var root=Smoke.install(dir.resolve("boot/root.zst"));
        Path source=Files.createTempFile(dir,"max-input-",".bin");
        try {
            long bytes=192L<<20;
            try(RandomAccessFile f=new RandomAccessFile(source.toFile(),"rw")){
                f.write(65);
                f.seek(bytes-1);
                f.write(90);
            }
            String digest=Smoke.hash(source);
            var file=new Guest.Input("large.bin",bytes,digest,()->Files.newInputStream(source));
            try(Guest g=new Guest(new LinuxEngine(Path.of(args[1])),jobs,Smoke.cache,kernel,root,List.of(),List.of(file))){
                Smoke.call(g,Smoke.python("import hashlib;print(hashlib.file_digest(open('input/large.bin','rb'),'sha256').hexdigest())"),digest);
                Smoke.call(g,Smoke.python("import os;assert not os.access('input/large.bin',os.W_OK);print('READ_ONLY')"),"READ_ONLY");
            }
            try(var entries=Files.list(jobs)){Smoke.ok(entries.findAny().isEmpty());}
        }finally{Files.deleteIfExists(source);}
    }
}
