// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import java.io.*;
import java.nio.file.*;
import java.security.*;
import java.util.Locale;
import java.util.function.BooleanSupplier;

/** Host-only cache. Specs originate in a reviewed app asset, never the model or response. */
public final class Cache {
    public static final class Spec {
        public final String name, sha256;
        public final long bytes;
        public Spec(String name, long bytes, String sha256) {
            if (!name.matches("Image|root\\.zst|[A-Za-z0-9_][A-Za-z0-9._+-]{1,180}\\.whl")
                    || bytes < 1 || bytes > 256L<<20 || !sha256.matches("[0-9a-f]{64}"))
                throw new IllegalArgumentException("bad_spec");
            this.name=name; this.bytes=bytes; this.sha256=sha256;
        }
    }
    private static final Object WRITER = new Object();
    private final Path root;
    private final java.util.function.LongSupplier usable;

    // Only below the host-owned no_backup root. Never resolve an application
    // directory alias before creating children or recovering staging files.
    static Path directory(Path dir) throws IOException {
        try { Files.createDirectory(dir); }
        catch(FileAlreadyExistsException exists) {
            if(!Files.isDirectory(dir,LinkOption.NOFOLLOW_LINKS)) throw new IOException("unsafe_directory");
        }
        return dir;
    }
    public Cache(Path privateDir) throws IOException {
        this(privateDir,()->privateDir.toFile().getUsableSpace());
    }
    Cache(Path privateDir, java.util.function.LongSupplier free) throws IOException {
        root=directory(privateDir);
        usable=free;
    }
    // Called once by the sole Android cache writer before its first install.
    // A process kill can leave an unfinished image larger than the free space
    // required for the next boot. Never follow links or touch published files.
    void recoverUnpacks() throws IOException {
        try(DirectoryStream<Path> files=Files.newDirectoryStream(root,"unpack-*.part")){
            for(Path p:files){
                if(p.getFileName().toString().matches("unpack-[0-9]+[.]part") &&
                   Files.isRegularFile(p,LinkOption.NOFOLLOW_LINKS)) Files.deleteIfExists(p);
            }
        }
    }
    public interface Source { InputStream open() throws IOException; }
    /** On device these are the only two boot assets and both come from this APK. */
    public void unpack(Spec kernel,Spec disk,Source compressedKernel,Source guest,BooleanSupplier stop) throws IOException {
        if(!kernel.name.equals("Image") || !disk.name.equals("root.zst"))throw new IOException("invalid_boot");
        install(kernel,kernelImage(compressedKernel),stop);
        install(disk,guest,stop);
    }
    static Source kernelImage(Source compressedKernel) {
        return ()->{
            InputStream in=compressedKernel.open();
            try{return new java.util.zip.GZIPInputStream(in,65536);}
            catch(IOException e){in.close();throw e;}
        };
    }
    private static MessageDigest digest() {
        try {return MessageDigest.getInstance("SHA-256");}
        catch(NoSuchAlgorithmException e){throw new AssertionError(e);}
    }
    static void check(BooleanSupplier stop) throws IOException {
        if(stop.getAsBoolean() || Thread.currentThread().isInterrupted()) throw new InterruptedIOException("cancelled");
    }
    static void copy(InputStream in, OutputStream out, long size, String expected, BooleanSupplier stop) throws IOException {
        MessageDigest hash=digest();
        byte[] buf=new byte[65536];
        long n=0;
        for(;;) {
            check(stop);
            int r=in.read(buf);
            if (r<0) break;
            n+=r;
            if(n>size) throw new IOException("oversize");
            hash.update(buf,0,r);
            if(out!=null) out.write(buf,0,r);
        }
        if(n!=size) throw new IOException("short_input");
        StringBuilder hex=new StringBuilder();
        for(byte b:hash.digest()) hex.append(String.format(Locale.ROOT,"%02x",b&255));
        if(!hex.toString().equals(expected)) throw new IOException("digest_mismatch");
        check(stop);
    }
    // Only for callers that hash every byte during a copy into a private staging file.
    Path sourceForCheckedCopy(Spec s) throws IOException {
        Path p=root.resolve(s.sha256);
        if(!Files.isRegularFile(p,LinkOption.NOFOLLOW_LINKS) || Files.size(p)!=s.bytes)
            throw new IOException("not_installed");
        return p;
    }
    public Path verified(Spec s, BooleanSupplier stop) throws IOException {
        Path p=sourceForCheckedCopy(s);
        try(InputStream in=Files.newInputStream(p, LinkOption.NOFOLLOW_LINKS)){
            copy(in,null,s.bytes,s.sha256,stop);
        }
        return p;
    }
    public Path install(Spec s, Source source, BooleanSupplier stop) throws IOException {
        // The service may replace its WorkerClient while an old writer unwinds.
        synchronized(WRITER) { return publish(s,source,stop); }
    }
    private Path publish(Spec s, Source source, BooleanSupplier stop) throws IOException {
        check(stop);
        try {return verified(s,stop);} catch(InterruptedIOException e){throw e;} catch(IOException missing){/* repair */}
        if(usable.getAsLong()<s.bytes+(32L<<20)) throw new IOException("insufficient_space");
        Path tmp=Files.createTempFile(root,"unpack-",".part");
        try {
            try(InputStream in=source.open(); FileOutputStream out=new FileOutputStream(tmp.toFile())){
                copy(in,out,s.bytes,s.sha256,stop);
                out.getFD().sync();
            }
            check(stop);
            return Files.move(tmp, root.resolve(s.sha256), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {Files.deleteIfExists(tmp);}
    }
}
