// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

/** One guest per trusted task lease. All blocking calls belong on an IO thread. */
public final class Guest implements AutoCloseable {
    public static final class Input {
        final String name,sha256;
        final long bytes;
        final Cache.Source source;
        public Input(String name,long bytes,String sha256,Cache.Source source) {
            if(!name.matches("[A-Za-z0-9_][A-Za-z0-9_.+-]{0,199}") || bytes<0 || bytes>192L<<20 ||
                    !sha256.matches("[0-9a-f]{64}")) throw new IllegalArgumentException("input_spec");
            this.name=name;this.bytes=bytes;this.sha256=sha256;this.source=source;
        }
    }
    private final Cache cache;
    private final Cache.Spec kernel,root;
    private final Cache.Source kernelSource,rootSource;
    interface Engine {
        void start(Path kernel,Path initrd) throws IOException;
        InputStream output() throws IOException;
        OutputStream input() throws IOException;
        void stop();
        default void booted() throws IOException {}
        default boolean dead(){return false;}
    }
    private final Path jobs;
    private final Engine engine;
    private final List<Cache.Spec> wheels;
    private final List<Input> inputs;
    private final ScheduledExecutorService timer=Executors.newSingleThreadScheduledExecutor(r->{
        Thread t=new Thread(r,"ubuntu-deadline");t.setDaemon(true);return t;
    });
    private volatile boolean closed;
    private InputStream serial;
    private OutputStream tx;
    private ScheduledFuture<?> alarm;
    private long generation;
    private boolean running, imports;
    private volatile String reason="closed";

    Guest(Engine engine, Path jobs, Cache cache, Cache.Spec kernel, Cache.Spec root,
          List<Cache.Spec> wheels, List<Input> inputs) {
        this(engine,jobs,cache,kernel,root,wheels,inputs,null,null);
    }
    Guest(Engine engine, Path jobs, Cache cache, Cache.Spec kernel, Cache.Spec root,
          List<Cache.Spec> wheels, List<Input> inputs, Cache.Source kernelSource, Cache.Source rootSource) {
        this.kernelSource=kernelSource;
        this.rootSource=rootSource;
        if(!kernel.name.equals("Image") || !root.name.equals("root.zst")) throw new IllegalArgumentException();
        this.engine=engine;this.jobs=jobs;this.cache=cache;this.kernel=kernel;this.root=root;
        this.wheels=new ArrayList<>(wheels);this.inputs=new ArrayList<>(inputs);
    }

    private void boot() throws IOException {
        if(serial!=null) return;
        // Verify cached bytes once, at the point of use. A cold install hashes
        // the signed asset as it writes its fsynced atomic publication.
        Path image=kernelSource==null ? cache.verified(kernel,()->closed)
            : cache.install(kernel,kernelSource,()->closed);
        // root.zst already contains a complete cpio trailer. Without an
        // overlay, pass the verified read-only file directly to the engine.
        if(inputs.isEmpty() && wheels.isEmpty()) {
            start(image,rootSource==null ? cache.verified(root,()->closed)
                : cache.install(root,rootSource,()->closed));
            return;
        }
        try (JobDirectory job=JobDirectory.create(jobs)) {
            Path initrd=job.initrd();
            // With an overlay, stream APK -> temporary initrd, never first
            // persist a second copy of root.zst. Both paths hash before start.
            if(rootSource==null) Boot.compose(initrd,cache,root,wheels,inputs,()->closed);
            else Boot.compose(initrd,cache,root,wheels,inputs,()->closed,rootSource);
            start(image,initrd);
        }
    }

    private void start(Path image,Path initrd) throws IOException {
        Cache.check(()->closed);
        engine.start(image,initrd);
        serial=new BufferedInputStream(engine.output());
        tx=new BufferedOutputStream(engine.input());
        for(int i=0;i<32;i++) {
            String greeting=line();
            if(greeting.equals("BUNNY3") || greeting.equals("BUNNY2") || greeting.equals("BUNNY1")){
                imports=greeting.equals("BUNNY3");
                engine.booted();
                return;
            }
        }
        throw new IOException("boot_protocol");
    }

    private String line() throws IOException {
        ByteArrayOutputStream b=new ByteArrayOutputStream();
        for(int n=0;n<=16400;n++){
            int ch=serial.read();
            if(ch<0) throw new EOFException("guest_exit");
            if(ch=='\n') return new String(b.toByteArray(),StandardCharsets.US_ASCII);
            b.write(ch);
        }
        throw new IOException("frame_limit");
    }
    static final class ArtifactFailure extends IOException {
        private static final long serialVersionUID=1L;
        ArtifactFailure(){super("artifact_unavailable");}
    }
    synchronized boolean supportsImports(){return imports && !isClosed();}
    // Called only after a fresh native approval. No JSON tool can select this frame.
    void addInputs(List<Input> files,long timeoutMs) throws IOException {
        synchronized(this){
            if(!supportsImports() || running || timeoutMs<=0) throw new IOException("input_fixed");
            running=true;
            arm(timeoutMs,"timeout");
        }
        try {
            transfer(files);
            synchronized(this){
                if(closed)throw new IOException(reason);
                running=false;
                arm(120000,"idle");
            }
        } catch(IOException | RuntimeException e){close();throw e;}
    }

    private void transfer(List<Input> files) throws IOException {
        if(!imports)throw new IOException("input_fixed");
        byte[] block=new byte[65536];
        for(Input file:files){
            tx.write(("@"+file.name+" "+file.bytes+" "+file.sha256+"\n").getBytes(StandardCharsets.US_ASCII));
            tx.flush();
            if(!line().equals("ACK"))throw new IOException("input_protocol");
            try(InputStream in=file.source.open()){
                for(long left=file.bytes;left>0;){
                    if(closed)throw new IOException(reason);
                    int n=in.read(block,0,(int)Math.min(block.length,left));
                    if(n<=0)throw new IOException("short_input");
                    tx.write(block,0,n);
                    left-=n;
                }
                tx.flush();
                if(in.read()!=-1 || !line().equals("IMPORTED"))throw new IOException("input_protocol");
            }
        }
    }

    private boolean exchange(byte[] request, OutputStream dest, long max) throws IOException {
        for(int pos=0;pos<request.length;pos+=768){
            tx.write('+');
            tx.write(Base64.getEncoder().encode(Arrays.copyOfRange(request,pos,Math.min(request.length,pos+768))));
            tx.write('\n');tx.flush();
            if(!line().equals("ACK")) throw new IOException("input_protocol");
        }
        tx.write('!');tx.write('\n');tx.flush();
        long n=0;
        for(;;) {
            String s=line();
            if(s.equals("END")) return true;
            // PID 1 has fully reaped the failed worker and is ready for a new request.
            if(s.equals("ERROR") && n==0 && max==(32L<<20)) return false;
            if(!s.startsWith("=")) throw new IOException("output_protocol");
            byte[] b;
            try {b=Base64.getDecoder().decode(s.substring(1));}
            catch(IllegalArgumentException e){throw new IOException("invalid_data");}
            if(b.length==0 || (n+=b.length)>max) throw new IOException("output_limit");
            dest.write(b);
        }
    }
    private synchronized void arm(long ms,String why) {
        if(alarm!=null) alarm.cancel(false);
        long token=++generation;
        alarm=timer.schedule(()->{
            synchronized(Guest.this){if(token==generation) stop(why);}
        },ms,TimeUnit.MILLISECONDS);
    }
    public byte[] call(byte[] request,long timeoutMs) throws IOException {
        ByteArrayOutputStream result=new ByteArrayOutputStream();
        run(request,timeoutMs,result,512*1024);
        return result.toByteArray();
    }
    /** Host initiates export to a temporary sink. Publish only after successful return. */
    public void export(String name,OutputStream staging,long timeoutMs) throws IOException {
        if(!name.matches("[A-Za-z0-9_][A-Za-z0-9_.+-]{0,199}")) throw new IOException("invalid_filename");
        String r="{\"name\":\"export\",\"args\":{\"path\":\""+name+"\"}}";
        run(r.getBytes(StandardCharsets.UTF_8),timeoutMs,staging,32L<<20);
    }
    private void run(byte[] request,long timeoutMs,OutputStream dest,long max) throws IOException {
        if(request.length<1 || request.length>262144 || timeoutMs<1 || timeoutMs>300000)
            throw new IOException("request_limit");
        synchronized(this){
            if(closed) throw new IOException(reason);
            if(running) throw new IOException("busy");
            running=true;
            arm(timeoutMs,"timeout");
        }
        try {
            boot();
            boolean success=exchange(request,dest,max);
            synchronized(this){
                if(closed) throw new IOException(reason);
                running=false;
                arm(120000,"idle");
            }
            if(!success)throw new ArtifactFailure();
        } catch(ArtifactFailure e) {
            throw e;
        } catch(IOException | RuntimeException e) {
            if(closed) throw new IOException(reason,e);
            close();
            throw e;
        }
    }
    public synchronized boolean isClosed(){return closed || engine.dead();}
    private synchronized void stop(String why) {
        if(closed)return;
        reason=why;closed=true;generation++;
        timer.shutdownNow();
        engine.stop();
    }
    @Override public void close(){stop("cancelled");}
}
