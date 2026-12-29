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
import org.json.JSONArray;

/** Main-process lease owner. The Node channel cannot invoke review() or approve().
 * Its only input writer is the bounded attachment copier. No caller-supplied host path. */
public final class TaskBroker implements AutoCloseable {
    public interface Factory {
        Guest open(List<Guest.Input> inputs, BooleanSupplier stopped) throws Exception;
    }
    private static final int CHUNK = 49152;
    private static final long IDLE = 45000, PRESSURE = 30000, TRANSFER = 120000, APPROVAL = 60000;
    private static final Set<String> OPERATIONS = new HashSet<>(Arrays.asList(
        "bash","python","pip_install","read","write","edit","glob","grep","unzip","export","skill"));
    private final Factory factory;
    private final BooleanSupplier pressure;
    private long sampleAt;
    private boolean constrained;
    private boolean underPressure() {
        long t=now();
        if(t>=sampleAt){
            sampleAt=t+5000;
            try { constrained=pressure.getAsBoolean(); }
            catch(RuntimeException unavailable) { constrained=false; }
        }
        return constrained;
    }
    private final Path staging;
    private final ScheduledThreadPoolExecutor watchdog = new ScheduledThreadPoolExecutor(1,r -> {
        Thread t = new Thread(r, "ubuntu-lease"); t.setDaemon(true); return t;
    });
    private Slot active;
    private long generation;
    private ScheduledFuture<?> expiry;
    private boolean closed;
    private static long now() { return TimeUnit.NANOSECONDS.toMillis(System.nanoTime()); }
    private static final class Part {
        final String alias, title;
        final long size;
        final Path file;
        final MessageDigest hash=MessageDigest.getInstance("SHA-256");
        long received;
        String digest;
        Part(JSONObject row,Path file) throws Exception {
            this.file=file;
            alias=row.getString("alias"); title=row.getString("title"); size=row.getLong("size");
            require(size>0 && size<=192L<<20 && title.length()<=240 &&
                alias.matches("[A-Za-z0-9_][A-Za-z0-9_.+-]{0,199}"),"input_budget");
        }
        Guest.Input snapshot() {
            return new Guest.Input(alias,size,digest,()->Files.newInputStream(file,LinkOption.NOFOLLOW_LINKS));
        }
    }
    private static final class Slot {
        final String task, key = UUID.randomUUID().toString();
        final List<Part> parts=new ArrayList<>();
        int next;
        String mode="",operation="",policy="default";
        final Path output;
        long size;
        int installed;
        long offset, used = now(), expires, deadline;
        long lastOffset=-1, replayUntil;
        String lastBlock;
        void forgetResult() {
            lastBlock=null;
            lastOffset=-1;
            resultId=null;
            discard(output);
        }
        final MessageDigest hash;
        String digest, approval, text, review, proof, artifact, resultId;
        int timeout;
        boolean granted, running;
        volatile String stopped;
        volatile Guest guest;
        Slot(String task, JSONArray rows, Path dir) throws Exception {
            this.task=task;
            require(rows.length()<=16,"input_budget");
            Set<String> names=new HashSet<>();
            long total=0;
            for(int i=0;i<rows.length();i++){
                Part part=new Part(rows.getJSONObject(i),dir.resolve(UUID.randomUUID()+".in"));
                require(names.add(part.alias.toLowerCase(Locale.ROOT)),"duplicate_alias");
                parts.add(part);
                total+=part.size;
            }
            require(total<=192L<<20,"input_budget");
            size=total;
            output=dir.resolve(key+".out");
            hash=MessageDigest.getInstance("SHA-256");
        }
    }
    public TaskBroker(Path dir, Factory factory) throws IOException {
        this(dir,factory,()->false);
    }
    public TaskBroker(Path dir, Factory factory, BooleanSupplier pressure) throws IOException {
        watchdog.setRemoveOnCancelPolicy(true);
        watchdog.setKeepAliveTime(TRANSFER,TimeUnit.MILLISECONDS);
        watchdog.allowCoreThreadTimeOut(true);
        this.pressure=pressure;
        this.factory=factory;
        staging=Cache.directory(dir);
        try (DirectoryStream<Path> files=Files.newDirectoryStream(staging)) {
            for (Path f:files) if (f.getFileName().toString().matches("[0-9a-f-]{36}[.](in|out)"))
                Files.deleteIfExists(f);
        }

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
    // Show the supporting code and file identities before the complete wire text.
    // Binary payloads are never interpreted as instructions on Android.
    private static String skillReview(JSONObject args) throws Exception {
        JSONArray files=args.optJSONArray("files");
        if(files==null || files.length()==0)return "";
        require(files.length()<=48,"input_budget");
        StringBuilder out=new StringBuilder();
        int total=0;
        for(int i=0;i<files.length();i++){
            JSONObject row=files.getJSONObject(i);
            String path=row.getString("path");
            byte[] bytes=Base64.getDecoder().decode(row.getString("base64"));
            total+=bytes.length;
            require(total<=122880 && path.length()<=200,"input_budget");
            String hash=hex(MessageDigest.getInstance("SHA-256").digest(bytes));
            require(hash.equals(row.getString("sha256")),"digest_mismatch");
            out.append(visible(path)).append(" (").append(bytes.length).append(" B)\nSHA-256 ")
                .append(hash).append('\n');
            if(path.endsWith(".py") || path.endsWith(".sh") || path.endsWith("requirements.txt")){
                String text=new String(bytes,StandardCharsets.UTF_8);
                out.append(visible(JSONObject.quote(text))).append('\n');
            }
        }
        return out.toString();
    }
    private static String hex(byte[] value) {
        StringBuilder b=new StringBuilder();
        for(byte v:value)b.append(String.format(Locale.ROOT,"%02x",v&255));
        return b.toString();
    }
    private static void discard(Path p) {
        try { Files.deleteIfExists(p); } catch(IOException ignored) { /* reap on restart */ }
    }
    static boolean pressureEvictable(long idle,boolean transferring,boolean awaiting){
        return idle>=PRESSURE && !transferring && !awaiting;
    }
    // Uploads and unread output retain the transport deadline. Only a
    // quiescent workspace gets the shorter idle window. Status never renews it.
    private static boolean transferring(Slot s){
        return s.digest==null || s.resultId!=null && s.lastBlock==null;
    }
    private long nextCheck(Slot s,long time){
        if(s.approval!=null)return s.expires;
        boolean transfer=transferring(s);
        long due=s.used+(transfer?TRANSFER:IDLE);
        if(!transfer && s.guest!=null && time<s.used+PRESSURE)due=s.used+PRESSURE;
        if(s.lastBlock!=null)due=Math.min(due,s.replayUntil);
        return due;
    }
    private void cancelExpiry(){
        generation++;
        if(expiry!=null)expiry.cancel(false);
        expiry=null;
    }
    // One wakeup per deadline, never a periodic tick. A late callback must
    // not cancel a replacement timer or retire another task.
    private void armExpiry(Slot s){
        if(s.running || s!=active || closed)return;
        cancelExpiry();
        long token=generation, t=now();
        expiry=watchdog.schedule(()->{
            synchronized(TaskBroker.this){
                if(token!=generation || active!=s || s.running)return;
                expire();
                if(active==s)armExpiry(s);
            }
        },Math.max(1,nextCheck(s,t)-t),TimeUnit.MILLISECONDS);
    }
    private synchronized void expire() {
        Slot s=active;
        if(s==null || s.running)return;
        long time=now(), idle=time-s.used;
        if(s.lastBlock!=null && time>=s.replayUntil)s.forgetResult();
        boolean transfer=transferring(s);
        boolean awaiting=s.approval!=null;
        if((awaiting ? time>=s.expires : idle>=(transfer?TRANSFER:IDLE)) ||
            s.guest!=null && (s.guest.isClosed() ||
            pressureEvictable(idle,transfer,awaiting) && underPressure()))
            retire(s,"expired");
    }
    private synchronized void retire(Slot s,String why) {
        if(active!=s)return;
        s.stopped=why;
        if(s.guest!=null)s.guest.close();
        for(Part part:s.parts) discard(part.file); discard(s.output);
        if(!s.running){
            active=null;
            cancelExpiry();
        }
    }
    public synchronized void release() { if(active!=null)retire(active,"cancelled"); }
    public synchronized void clearCache(Path dir) throws IOException {
        require(active==null,"busy");
        clearIdleCache(dir);
    }
    static void clearIdleCache(Path dir) throws IOException {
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
        m.put("policy",s.policy);m.put("operation",s.operation);m.put("text",s.review);m.put("proof",s.proof);return m;
    }
    public synchronized void approve(String task,String id,String proof) throws IOException {
        Slot s=pending(task,id);
        require(!s.granted && s.proof.equals(proof),"approval_changed");
        s.granted=true;
    }
    // Flutter foreground only. Skills and publishing always need a fresh review.
    private static boolean eligible(String mode,String op) {
        if(!"auto".equals(mode) && !"bypassPermissions".equals(mode))return false;
        switch(op){
            case "read": case "glob": case "grep": case "python": return true;
            case "write": case "edit": case "unzip": case "bash": case "pip_install":
                return "bypassPermissions".equals(mode);
            default: return false;
        }
    }
    public synchronized void grantTask(String task,String id,String proof,String mode) throws IOException {
        Slot s=pending(task,id);
        require(mode.equals(s.policy) && eligible(mode,s.operation),"manual_only");
        approve(task,id,proof);
        s.mode=mode;
    }
    public synchronized boolean automatic(String task,String id,String mode) throws IOException {
        Slot s=pending(task,id);
        if(!s.mode.equals(mode))s.mode="";
        if(s.granted || !s.mode.equals(mode) || !eligible(mode,s.operation))return false;
        s.granted=true;
        return true;
    }
    public synchronized void revoke(String task,String id) {
        if(active!=null && active.task.equals(task) && id.equals(active.approval)){
            active.mode="";active.granted=false;
        }
    }
    private static JSONObject result() throws Exception {
        return new JSONObject().put("ubuntu",true).put("ok",true);
    }
    static JSONObject idleStatus(JSONObject q) throws Exception {
        if(!q.optString("session").matches("[A-Za-z0-9_.:-]{1,160}"))
            return result().put("ok",false).put("error","invalid_session");
        return result().put("available",true).put("occupied",false).put("lease","").put("inputs",0);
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
            if(op.equals("status") && s==null)return idleStatus(q);
            if(op.equals("status"))return result().put("available",true)
                .put("occupied",!s.task.equals(task))
                .put("lease",s.task.equals(task)?s.key:"")
                .put("inputs",s.task.equals(task)?s.parts.size():0);
            if(op.equals("open")) {
                require(!cancelled.getAsBoolean(),"cancelled");
                require(s==null,"busy");
                require(!underPressure(),"memory_pressure");
                Slot fresh=new Slot(task,q.getJSONArray("inputs"),staging);
                require(staging.toFile().getUsableSpace()>2*fresh.size+(256L<<20),"insufficient_space");
                active=fresh;
                armExpiry(fresh);
                return result().put("lease",active.key);
            }
            require(s!=null && s.task.equals(task) && s.key.equals(q.getString("lease")) && s.stopped==null,"workspace_lost");
            if(op.equals("release")) {retire(s,"cancelled");return result();}
            require(!s.running,"busy");
            require(!cancelled.getAsBoolean(),"cancelled");
            if(op.equals("extend")) {
                require(s.guest!=null && s.guest.supportsImports() && s.digest!=null &&
                    s.installed==s.parts.size() && s.approval==null &&
                    (s.resultId==null || s.lastBlock!=null),"input_fixed");
                Slot batch=new Slot(task,q.getJSONArray("inputs"),staging);
                require(!batch.parts.isEmpty() && s.parts.size()+batch.parts.size()<=16,"input_budget");
                long total=batch.size;
                for(Part old:s.parts){
                    total+=old.size;
                    for(Part part:batch.parts)require(!old.alias.equalsIgnoreCase(part.alias),"duplicate_alias");
                }
                require(total<=192L<<20,"input_budget");
                require(staging.toFile().getUsableSpace()>batch.size+(32L<<20),"insufficient_space");
                s.parts.addAll(batch.parts);
                s.size=batch.size;s.offset=0;s.digest=null;s.used=now();
                s.mode="";s.granted=false;s.proof=null;s.forgetResult();
                return result();
            }
            if(op.equals("append")) {
                require(s.digest==null && s.offset==q.getLong("offset"),"input_fixed");
                String data=q.getString("data");
                require(data.length()<=65536,"input_limit");
                byte[] raw=Base64.getDecoder().decode(data);
                require(raw.length>0 && s.offset+raw.length<=s.size,"input_limit");
                require(s.next<s.parts.size(),"input_limit");
                Part part=s.parts.get(s.next);
                require(part.received+raw.length<=part.size,"input_limit");
                Files.write(part.file,raw,part.received==0?StandardOpenOption.CREATE_NEW:StandardOpenOption.WRITE,
                    StandardOpenOption.APPEND,LinkOption.NOFOLLOW_LINKS);
                part.hash.update(raw);part.received+=raw.length;
                if(part.received==part.size){part.digest=hex(part.hash.digest());s.next++;}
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
                String extra=name.equals("skill")?skillReview(parsed.getJSONObject("args")):"";
                s.forgetResult();
                s.approval=id;s.text=text;s.timeout=timeout;s.artifact=artifact;
                s.granted=false;s.used=now();s.expires=s.used+APPROVAL;
                armExpiry(s);
                s.proof=UUID.randomUUID().toString();
                s.operation=name;
                s.policy=q.optString("mode","default");
                if(!s.mode.equals(s.policy))s.mode="";
                StringBuilder inputs=new StringBuilder();
                for(Part part:s.parts)inputs.append(visible(JSONObject.quote(part.title)))
                    .append(" → /work/input/").append(part.alias).append(" (").append(part.size)
                    .append(" B)\nSHA-256 ").append(part.digest).append("\n");
                s.review="本机处理 · "+name+" · "+timeout+" ms\n"+
                    inputs.toString()+extra+
                    (artifact!=null?"→ "+artifact+"\n":"")+visible(text);
                return result();
            }
            if(op.equals("take")) {
                require(s.resultId!=null && s.resultId.equals(q.getString("approval")),"no_output");
                long pos=q.getLong("offset");
                // Only the final frame is retained briefly. A lost transport response
                // can be read again without authorizing or replaying the operation.
                if(s.lastBlock!=null){
                    require(s.lastOffset==pos && now()<s.replayUntil,"no_output");
                    return result().put("data",s.lastBlock);
                }
                try(RandomAccessFile in=new RandomAccessFile(s.output.toFile(),"r")){
                    require(pos>=0 && pos<in.length(),"invalid_offset");
                    in.seek(pos);
                    byte[] part=new byte[(int)Math.min(CHUNK,in.length()-pos)];
                    in.readFully(part);
                    s.used=now();
                    String block=Base64.getEncoder().encodeToString(part);
                    if(in.getFilePointer()==in.length()){
                        s.lastBlock=block;s.lastOffset=pos;s.replayUntil=now()+15000;
                        armExpiry(s);
                        discard(s.output);
                    }
                    return result().put("data",block);
                }
            }
            require(op.equals("run"),"unknown_operation");
            pending(task,q.getString("approval"));
            require(s.granted && s.text.equals(q.getString("text")) && s.timeout==q.getInt("timeoutMs"),"approval_changed");
            cancelExpiry();
            s.running=true;s.granted=false;s.approval=null;s.expires=0;s.resultId=null;s.deadline=now()+s.timeout;
        }
        return execute(s,q.getString("approval"),cancelled);
    }
    // A scheduled callback can already be running when cancel(false) returns.
    // Each execution owns its guard, even when the next command reuses the slot.
    static final class RunWatch implements Runnable {
        private final Object monitor;
        private final BooleanSupplier cancelled;
        private final long deadline;
        private final java.util.function.Consumer<String> stop;
        private boolean armed=true;

        RunWatch(Object monitor,BooleanSupplier cancelled,long deadline,java.util.function.Consumer<String> stop){
            this.monitor=monitor;this.cancelled=cancelled;this.deadline=deadline;this.stop=stop;
        }
        void disarm(){
            synchronized(monitor){armed=false;}
        }
        @Override public void run(){
            boolean cancel=cancelled.getAsBoolean();
            synchronized(monitor){
                if(!armed || (!cancel && now()<deadline))return;
                armed=false;
                stop.accept(cancel?"cancelled":"timeout");
            }
        }
    }
    private JSONObject execute(Slot s,String id,BooleanSupplier cancelled) throws Exception {
        RunWatch guard=new RunWatch(this,cancelled,s.deadline,why->retire(s,why));
        ScheduledFuture<?> watch=watchdog.scheduleWithFixedDelay(guard,50,50,TimeUnit.MILLISECONDS);
        try {
            if(s.guest==null){
                List<Guest.Input> files=new ArrayList<>();
                for(Part part:s.parts)files.add(part.snapshot());
                s.guest=factory.open(files,()->s.stopped!=null || cancelled.getAsBoolean());
                s.installed=s.parts.size();
            } else if(s.installed<s.parts.size()){
                List<Guest.Input> extra=new ArrayList<>();
                for(Part part:s.parts.subList(s.installed,s.parts.size()))extra.add(part.snapshot());
                s.guest.addInputs(extra,s.deadline-now());
                s.installed=s.parts.size();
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
            for(Part part:s.parts) discard(part.file);
            long size=Files.size(s.output);
            if(size==0 && s.artifact!=null)throw new Guest.ArtifactFailure();
            require(size>0 && size<=(s.artifact==null?524288:32L<<20),"output_limit");
            synchronized(this){
                require(s.stopped==null && !cancelled.getAsBoolean(),"cancelled");
                require(now()<s.deadline,"timeout");
                guard.disarm();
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
            guard.disarm();
            watch.cancel(false);
            synchronized(this){
                s.running=false;s.used=now();
                if(s.stopped!=null)retire(s,s.stopped);
                else armExpiry(s);
            }
        }
    }
}
