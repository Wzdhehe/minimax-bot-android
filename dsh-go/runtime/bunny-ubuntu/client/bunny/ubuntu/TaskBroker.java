// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BooleanSupplier;
import org.json.JSONObject;

/** Main-process lease owner. The Node channel cannot invoke review() or approve().
 * Its only input writer is the bounded attachment copier. No caller-supplied host path. */
public final class TaskBroker implements AutoCloseable {
    public interface Factory {
        Guest open(List<Guest.Input> inputs, BooleanSupplier stopped) throws Exception;
    }
    private static final int CHUNK = 49152;
    private static final long IDLE = 120000;
    private static final Set<String> OPERATIONS = new HashSet<>(Arrays.asList(
        "bash","python","pip_install","read","write","edit","glob","grep","unzip","export"));
    private final Factory factory;
    private final Path staging;
    private final ScheduledExecutorService watchdog = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "ubuntu-lease"); t.setDaemon(true); return t;
    });
    private Slot active;
    private boolean closed;
    private static long now() { return TimeUnit.NANOSECONDS.toMillis(System.nanoTime()); }
    private static final class Slot {
        final String task, key = UUID.randomUUID().toString(), alias, title;
        final Path input, output;
        final long size;
        long offset, used = now(), expires, deadline;
        final MessageDigest hash;
        String digest, approval, text, review, proof, artifact, resultId;
        int timeout;
        boolean granted, running;
        volatile String stopped;
        volatile Guest guest;
        Slot(String task, String alias, String title, long size, Path dir) throws Exception {
            this.task=task; this.alias=alias; this.title=title; this.size=size;
            input=dir.resolve(key+".in"); output=dir.resolve(key+".out");
            hash=MessageDigest.getInstance("SHA-256");
        }
    }
    public TaskBroker(Path dir, Factory factory) throws IOException {
        this.factory=factory;
        staging=Files.createDirectories(dir);
        try (DirectoryStream<Path> files=Files.newDirectoryStream(staging)) {
            for (Path f:files) if (f.getFileName().toString().matches("[0-9a-f-]{36}[.](in|out)"))
                Files.deleteIfExists(f);
        }
        watchdog.scheduleWithFixedDelay(this::expire,1,1,TimeUnit.SECONDS);
    }
    private static void require(boolean ok,String code) throws IOException {
        if (!ok) throw new IOException(code);
    }
    private static String visible(String value) {
        // Directional overrides must never hide the command or filename in the UI.
        StringBuilder text=new StringBuilder();
        for(int i=0;i<value.length();i++){
            char c=value.charAt(i);
            if(Character.getType(c)==Character.FORMAT || Character.isISOControl(c))
                text.append(String.format(Locale.ROOT,"[U+%04X]",(int)c));
            else text.append(c);
        }
        return text.toString();
    }
    private static String hex(byte[] value) {
        StringBuilder b=new StringBuilder();
        for(byte v:value)b.append(String.format(Locale.ROOT,"%02x",v&255));
        return b.toString();
    }
    private static void discard(Path p) {
        try { Files.deleteIfExists(p); } catch(IOException ignored) { /* reap on restart */ }
    }
    private synchronized void expire() {
        Slot s=active;
        if(s!=null && !s.running && (now()-s.used>=IDLE || s.guest!=null && s.guest.isClosed()))
            retire(s,"expired");
    }
    private synchronized void retire(Slot s,String why) {
        if(active!=s)return;
        s.stopped=why;
        if(s.guest!=null)s.guest.close();
        discard(s.input); discard(s.output);
        if(!s.running)active=null;
    }
    public synchronized void release() { if(active!=null)retire(active,"cancelled"); }
    public synchronized void clearCache(Path dir) throws IOException {
        require(active==null,"busy");
        if(!Files.isDirectory(dir,LinkOption.NOFOLLOW_LINKS))return;
        try(DirectoryStream<Path> rows=Files.newDirectoryStream(dir)){
            for(Path row:rows)if(Files.isRegularFile(row,LinkOption.NOFOLLOW_LINKS) &&
                row.getFileName().toString().matches("[a-f0-9]{64}|unpack-[0-9]+[.]part"))Files.delete(row);
        }
    }
    public synchronized boolean occupied(){ return active!=null; }
    public synchronized boolean running(){ return active!=null && active.guest!=null && !active.guest.isClosed(); }
    @Override public synchronized void close(){ closed=true;release();watchdog.shutdownNow(); }

    private Slot pending(String task,String id) throws IOException {
        Slot s=active;
        require(s!=null && s.task.equals(task) && id!=null && id.equals(s.approval)
            && s.stopped==null && !s.running && now()<s.expires, "approval_expired");
        return s;
    }
    // Flutter channel only. The proof binds the *full* native preview, not a shortened card.
    public synchronized Map<String,String> review(String task,String id) throws IOException {
        Slot s=pending(task,id);
        Map<String,String> m=new HashMap<>();
        m.put("text",s.review);m.put("proof",s.proof);return m;
    }
    public synchronized void approve(String task,String id,String proof) throws IOException {
        Slot s=pending(task,id);
        require(!s.granted && s.proof.equals(proof),"approval_changed");
        s.granted=true;
    }
    public synchronized void revoke(String task,String id) {
        if(active!=null && active.task.equals(task) && id.equals(active.approval))active.approval=null;
    }
    private static JSONObject result() throws Exception {
        return new JSONObject().put("ubuntu",true).put("ok",true);
    }
    public JSONObject command(JSONObject q,BooleanSupplier cancelled) throws Exception {
        try { return dispatch(q,cancelled); }
        catch(Exception e) {
            String code=e.getMessage();
            if(code==null || !code.matches("[a-z_]{1,48}"))code="worker_failed";
            return result().put("ok",false).put("error",code);
        }
    }
    private JSONObject dispatch(JSONObject q,BooleanSupplier cancelled) throws Exception {
        String op=q.getString("ubuntu"),task=q.getString("session");
        require(task.matches("[A-Za-z0-9_.:-]{1,160}"),"invalid_session");
        Slot s;
        synchronized(this) {
            require(!closed,"disabled");
            expire();
            s=active;
            if(op.equals("status"))return result().put("available",true)
                .put("occupied",s!=null && !s.task.equals(task))
                .put("lease",s!=null && s.task.equals(task)?s.key:"")
                .put("alias",s!=null && s.task.equals(task)?s.alias:"");
            if(op.equals("open")) {
                require(s==null,"busy");
                long n=q.getLong("size");
                String alias=q.getString("alias"),title=q.getString("title");
                require(n>=0 && n<=192L<<20 && title.length()<=240 && (n==0?alias.isEmpty():
                    alias.matches("[A-Za-z0-9_][A-Za-z0-9_.+-]{0,199}")),"input_budget");
                require(staging.toFile().getUsableSpace()>2*n+(256L<<20),"insufficient_space");
                active=new Slot(task,alias,title,n,staging);
                return result().put("lease",active.key);
            }
            require(s!=null && s.task.equals(task) && s.key.equals(q.getString("lease")) && s.stopped==null,"workspace_lost");
            if(op.equals("release")) {retire(s,"cancelled");return result();}
            require(!s.running,"busy");
            require(!cancelled.getAsBoolean(),"cancelled");
            if(op.equals("append")) {
                require(s.digest==null && s.offset==q.getLong("offset"),"input_fixed");
                String data=q.getString("data");
                require(data.length()<=65536,"input_limit");
                byte[] raw=Base64.getDecoder().decode(data);
                require(raw.length>0 && s.offset+raw.length<=s.size,"input_limit");
                Files.write(s.input,raw,StandardOpenOption.CREATE,StandardOpenOption.APPEND,LinkOption.NOFOLLOW_LINKS);
                s.hash.update(raw);s.offset+=raw.length;s.used=now();
                return result().put("offset",s.offset);
            }
            if(op.equals("plan")) {
                require(s.size==s.offset,"short_input");
                if(s.digest==null)s.digest=hex(s.hash.digest());
                require(s.digest.equals(q.getString("digest")),"input_fixed");
                String text=q.getString("text"),id=q.getString("approval");
                int timeout=q.getInt("timeoutMs");
                require(timeout>=1 && timeout<=300000 && text.getBytes(StandardCharsets.UTF_8).length<=262144
                    && id.matches("perm_[a-zA-Z0-9-]{8,64}"),"invalid_request");
                require(!text.contains("\\u0000"),"invalid_request");
                JSONObject parsed=new JSONObject(text);
                String name=parsed.getString("name");
                require(OPERATIONS.contains(name) && parsed.length()==2,"invalid_request");
                String artifact=null;
                if(name.equals("export")){
                    artifact=parsed.getJSONObject("args").getString("path");
                    require(artifact.matches("[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,199}"),"invalid_filename");
                    require(s.guest!=null,"workspace_lost");
                }
                require(s.approval==null || !s.approval.equals(id),"duplicate_plan");
                s.approval=id;s.text=text;s.timeout=timeout;s.artifact=artifact;
                s.granted=false;s.used=now();s.expires=now()+60000;
                s.proof=UUID.randomUUID().toString();
                s.review="Ubuntu · "+name+" · "+timeout+" ms\n"+
                    (s.size>0 ? visible(JSONObject.quote(s.title))+" → /work/input/"+s.alias+" ("+s.size+" B)\nSHA-256 "+s.digest+"\n" : "")+
                    (artifact!=null?"→ "+artifact+"\n":"")+visible(text);
                return result();
            }
            if(op.equals("take")) {
                require(s.resultId!=null && s.resultId.equals(q.getString("approval")),"no_output");
                long pos=q.getLong("offset");
                try(RandomAccessFile in=new RandomAccessFile(s.output.toFile(),"r")){
                    require(pos>=0 && pos<in.length(),"invalid_offset");
                    in.seek(pos);
                    byte[] part=new byte[(int)Math.min(CHUNK,in.length()-pos)];
                    in.readFully(part);
                    if(in.getFilePointer()==in.length()){s.resultId=null;discard(s.output);}
                    return result().put("data",Base64.getEncoder().encodeToString(part));
                }
            }
            require(op.equals("run"),"unknown_operation");
            pending(task,q.getString("approval"));
            require(s.granted && s.text.equals(q.getString("text")) && s.timeout==q.getInt("timeoutMs"),"approval_changed");
            s.running=true;s.granted=false;s.approval=null;s.resultId=null;s.deadline=now()+s.timeout;
        }
        return execute(s,q.getString("approval"),cancelled);
    }
    private JSONObject execute(Slot s,String id,BooleanSupplier cancelled) throws Exception {
        ScheduledFuture<?> watch=watchdog.scheduleWithFixedDelay(()->{
            if(cancelled.getAsBoolean())retire(s,"cancelled");
            else if(now()>=s.deadline)retire(s,"timeout");
        },50,50,TimeUnit.MILLISECONDS);
        try {
            if(s.guest==null){
                List<Guest.Input> files=s.size==0?Collections.emptyList():Collections.singletonList(
                    new Guest.Input(s.alias,s.size,s.digest,()->Files.newInputStream(s.input,LinkOption.NOFOLLOW_LINKS)));
                s.guest=factory.open(files,()->s.stopped!=null || cancelled.getAsBoolean());
            }
            require(s.stopped==null && !cancelled.getAsBoolean(),"cancelled");
            long remaining=s.deadline-now();
            require(remaining>0,"timeout");
            discard(s.output);
            MessageDigest md=MessageDigest.getInstance("SHA-256");
            try(OutputStream out=new DigestOutputStream(Files.newOutputStream(s.output,StandardOpenOption.CREATE_NEW),md)){
                if(s.artifact!=null)s.guest.export(s.artifact,out,remaining);
                else out.write(s.guest.call(s.text.getBytes(StandardCharsets.UTF_8),remaining));
            }
            discard(s.input);
            long size=Files.size(s.output);
            if(size==0 && s.artifact!=null)throw new Guest.ArtifactFailure();
            require(size>0 && size<=(s.artifact==null?524288:32L<<20),"output_limit");
            synchronized(this){
                require(s.stopped==null && !cancelled.getAsBoolean(),"cancelled");
                s.resultId=id;
                return result().put("bytes",size).put("sha256",hex(md.digest()));
            }
        } catch(Guest.ArtifactFailure missing) {
            discard(s.output);
            throw missing;
        } catch(Exception e) {
            if(s.stopped!=null)throw new IOException(s.stopped);
            retire(s,"worker_failed");throw e;
        } finally {
            watch.cancel(false);
            synchronized(this){
                s.running=false;s.used=now();
                if(s.stopped!=null)retire(s,s.stopped);
            }
        }
    }
}
