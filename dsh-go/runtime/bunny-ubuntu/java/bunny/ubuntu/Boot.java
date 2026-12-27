// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.function.BooleanSupplier;

/** Compose a second, uncompressed newc archive. No shared mount or guest-selected host path. */
final class Boot {
    private final OutputStream out;
    private int ino;
    private Boot(OutputStream out) {this.out=out;}

    private void header(String name, long bytes) throws IOException {
        StringBuilder h=new StringBuilder("070701");
        for(long v:new long[]{++ino,0100444,0,0,1,0,bytes,0,0,0,0,name.length()+1,0})
            h.append(String.format(Locale.ROOT,"%08x",v));
        h.append(name).append('\0');
        out.write(h.toString().getBytes(StandardCharsets.US_ASCII));
        pad(h.length());
    }
    private void pad(long n) throws IOException {out.write(new byte[(int)(-n&3)]);}
    static void compose(Path file, Cache cache, Cache.Spec root, List<Cache.Spec> wheels,
                        List<Guest.Input> inputs, BooleanSupplier stop) throws IOException {
        compose(file,cache,root,wheels,inputs,stop,
            ()->Files.newInputStream(cache.sourceForCheckedCopy(root),LinkOption.NOFOLLOW_LINKS));
    }
    static void compose(Path file, Cache cache, Cache.Spec root, List<Cache.Spec> wheels,
                        List<Guest.Input> inputs, BooleanSupplier stop, Cache.Source source) throws IOException {
        Map<String,Guest.Input> parts=new LinkedHashMap<>();
        if(!root.name.equals("root.zst") || wheels.size()>128 || inputs.size()>64)
            throw new IOException("invalid_boot");
        long total=0;
        for(Cache.Spec w:wheels){
            if(!w.name.endsWith(".whl")) throw new IOException("wheel_name");
            Path p=cache.verified(w,stop);
            Guest.Input i=new Guest.Input(w.name,w.bytes,w.sha256,()->Files.newInputStream(p,LinkOption.NOFOLLOW_LINKS));
            if(parts.put("wheels/"+w.name,i)!=null) throw new IOException("duplicate");
            total+=w.bytes;
        }
        for(Guest.Input i:inputs){
            if(parts.put("work/input/"+i.name,i)!=null) throw new IOException("duplicate");
            total+=i.bytes;
        }
        if(total>192L<<20) throw new IOException("input_budget");
        if(file.getParent().toFile().getUsableSpace()<total+root.bytes+(32L<<20)) throw new IOException("insufficient_space");
        // Cache.copy validates the root SHA before engine.start. Do not read it twice.
        Cache.check(stop);
        try(OutputStream out=new BufferedOutputStream(Files.newOutputStream(file, StandardOpenOption.CREATE_NEW));
            InputStream in=source.open()){
            Cache.copy(in,out,root.bytes,root.sha256,stop);
            Boot b=new Boot(out);
            b.pad(root.bytes);
            for(Map.Entry<String,Guest.Input> e:parts.entrySet()){
                Guest.Input i=e.getValue();
                b.header(e.getKey(),i.bytes);
                try(InputStream src=i.source.open()){Cache.copy(src,out,i.bytes,i.sha256,stop);}
                b.pad(i.bytes);
            }
            b.header("TRAILER!!!",0);
        }
    }
}
