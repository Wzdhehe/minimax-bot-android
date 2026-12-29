// SPDX-License-Identifier: AGPL-3.0-only
// Test-only support for V13/V14 guest acceptance. Never compiled into product.
package bunny.ubuntu;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.*;
import org.json.*;

/** Fake Guest engine implementing the real serial framing without QEMU. */
public class TestSupport {
    public static final String DEFAULT_RESPONSE =
        "{\"ok\":true,\"exit_code\":0,\"stdout\":\"fake\",\"stderr\":\"\",\"truncated\":false}";

    public static void check(boolean ok,String message){if(!ok)throw new AssertionError(message);}
    public static void checkEq(Object actual,Object expected,String what){
        if(!Objects.equals(actual,expected))throw new AssertionError(what+": expected="+expected+" actual="+actual);
    }
    public static String sha256(byte[] data){
        try{
            MessageDigest md=MessageDigest.getInstance("SHA-256"); md.update(data);
            StringBuilder b=new StringBuilder();
            for(byte x:md.digest())b.append(String.format(Locale.ROOT,"%02x",x&255));
            return b.toString();
        }catch(Exception e){throw new RuntimeException(e);}
    }
    public static byte[] bytes(int n,int seed){
        byte[] b=new byte[n]; for(int i=0;i<n;i++)b[i]=(byte)((i*31+seed)&255); return b;
    }
    public static byte[] parseData(String s){return Base64.getDecoder().decode(s);}

    public static class FakeEngine implements Guest.Engine {
        private PipedInputStream toGuestIn;
        private PipedOutputStream toGuestOut;
        private PipedInputStream fromGuestIn;
        private PipedOutputStream fromGuestOut;
        private Thread reader;
        private volatile boolean dead;
        private final Object stopMonitor=new Object();
        public volatile byte[] response=DEFAULT_RESPONSE.getBytes(StandardCharsets.UTF_8);
        public volatile byte[] exportData="EXPORTED-DATA".getBytes(StandardCharsets.UTF_8);
        public volatile String missingExport="missing";
        public volatile long delayMs=0;
        public volatile boolean delayAll=false;
        public final AtomicInteger starts=new AtomicInteger();
        public final AtomicInteger stops=new AtomicInteger();
        public final AtomicInteger calls=new AtomicInteger();
        public final AtomicInteger exports=new AtomicInteger();
        public final AtomicInteger imports=new AtomicInteger();
        public final AtomicLong importedBytes=new AtomicLong();
        public final List<String> importedNames=Collections.synchronizedList(new ArrayList<>());
        public volatile byte[] capturedInitrd;
        public volatile String capturedInitrdName="";
        public volatile byte[] lastImport=new byte[0];
        public final CountDownLatch requestStarted=new CountDownLatch(1);

        @Override public void start(Path kernel,Path initrd)throws IOException{
            starts.incrementAndGet();
            try{
                capturedInitrdName=initrd.getFileName().toString();
                long size=Files.size(initrd);
                if(size<=16*1024*1024)capturedInitrd=Files.readAllBytes(initrd);
                else capturedInitrd=new byte[0];
            }catch(IOException e){capturedInitrd=new byte[0];}
            toGuestIn=new PipedInputStream(1<<20);
            toGuestOut=new PipedOutputStream(toGuestIn);
            fromGuestIn=new PipedInputStream(1<<20);
            fromGuestOut=new PipedOutputStream(fromGuestIn);
            reader=new Thread(this::run,"fake-guest-engine"); reader.setDaemon(true); reader.start();
            writeAscii("BUNNY3\n");
        }
        private synchronized void writeAscii(String s)throws IOException{
            toGuestOut.write(s.getBytes(StandardCharsets.US_ASCII)); toGuestOut.flush();
        }
        private void sendBytes(byte[] data)throws IOException{
            for(int off=0;off<data.length;off+=12288){
                int n=Math.min(12288,data.length-off);
                String b64=Base64.getEncoder().encodeToString(Arrays.copyOfRange(data,off,off+n));
                writeAscii("="+b64+"\n");
            }
            writeAscii("END\n");
        }
        private int readByte(InputStream in)throws IOException{return in.read();}
        private String readLine(InputStream in)throws IOException{
            ByteArrayOutputStream b=new ByteArrayOutputStream();
            while(true){
                int c=readByte(in);
                if(c<0)return b.size()==0?null:new String(b.toByteArray(),StandardCharsets.US_ASCII);
                if(c=='\n')return new String(b.toByteArray(),StandardCharsets.US_ASCII);
                b.write(c);
                if(b.size()>20000)throw new IOException("line_limit");
            }
        }
        private void readFully(InputStream in,long count,ByteArrayOutputStream sink)throws IOException{
            byte[] buf=new byte[65536]; long left=count;
            while(left>0){
                int n=in.read(buf,0,(int)Math.min(buf.length,left));
                if(n<0)throw new EOFException("short_input");
                if(sink!=null)sink.write(buf,0,n);
                left-=n;
            }
        }
        private void waitDelay(boolean delay)throws InterruptedException{
            long ms=delay?delayMs:0;
            if(ms<=0)return;
            synchronized(stopMonitor){
                long end=System.nanoTime()+ms*1_000_000L;
                while(!dead){
                    long left=end-System.nanoTime();
                    if(left<=0)break;
                    stopMonitor.wait(Math.max(1,left/1_000_000L));
                }
            }
        }
        private void run(){
            ByteArrayOutputStream payload=new ByteArrayOutputStream();
            try{
                InputStream in=fromGuestIn;
                for(;;){
                    String line=readLine(in);
                    if(line==null)break;
                    if(line.startsWith("@")){
                        String[] p=line.substring(1).split(" ");
                        check(p.length==3,"header_fields");
                        long left=Long.parseLong(p[1]);
                        writeAscii("ACK\n");
                        ByteArrayOutputStream raw=new ByteArrayOutputStream();
                        readFully(in,left,raw);
                        byte[] data=raw.toByteArray();
                        if(!sha256(data).equals(p[2]))throw new IOException("digest_mismatch");
                        lastImport=data; imports.incrementAndGet(); importedBytes.addAndGet(data.length);
                        importedNames.add(p[0]);
                        writeAscii("IMPORTED\n");
                    }else if(line.startsWith("+")){
                        JSONArray frames=new JSONArray(); // not used; accumulate raw base64 text
                        payload.write(Base64.getDecoder().decode(line.substring(1)));
                        writeAscii("ACK\n");
                    }else if(line.equals("!")){
                        calls.incrementAndGet(); requestStarted.countDown();
                        byte[] requestBytes=payload.toByteArray(); payload.reset();
                        JSONObject req=new JSONObject(new String(requestBytes,StandardCharsets.UTF_8));
                        String name=req.getString("name");
                        if(delayAll||delayMs>0)waitDelay(true);
                        if("export".equals(name)){
                            exports.incrementAndGet();
                            String path=req.getJSONObject("args").getString("path");
                            if(path.contains(missingExport)){writeAscii("ERROR\n");continue;}
                            sendBytes(exportData);
                        }else{
                            sendBytes(response);
                        }
                    }else{
                        throw new IOException("unexpected_frame:"+line);
                    }
                }
            }catch(Throwable t){
                if(!dead){/* engine loop ended; recorded via calls/stops */}
            }
        }
        @Override public InputStream output(){return toGuestIn;}
        @Override public OutputStream input(){return fromGuestOut;}
        @Override public void stop(){
            dead=true; stops.incrementAndGet();
            synchronized(stopMonitor){stopMonitor.notifyAll();}
            try{toGuestOut.close();}catch(Exception ignored){}
            try{fromGuestOut.close();}catch(Exception ignored){}
            if(reader!=null)reader.interrupt();
        }
        @Override public boolean dead(){return dead;}
    }

    public static class Fixture implements AutoCloseable {
        public final Path dir,cacheDir,transferDir,jobsDir;
        public final Cache cache;
        public final Cache.Spec kernelSpec,rootSpec;
        public final AtomicBoolean pressure=new AtomicBoolean(false);
        public final List<FakeEngine> engines=Collections.synchronizedList(new ArrayList<>());
        public volatile Consumer<FakeEngine> engineConfig=e->{};
        public final TaskBroker broker;
        public final AtomicInteger factoryCalls=new AtomicInteger();

        public Fixture(Path dir,byte[] response,byte[] exportData,long delayMs)throws Exception{
            this.dir=dir; Files.createDirectories(dir);
            cacheDir=dir.resolve("cache"); transferDir=dir.resolve("transfer"); jobsDir=dir.resolve("jobs");
            Files.createDirectories(cacheDir); Files.createDirectories(transferDir); Files.createDirectories(jobsDir);
            cache=new Cache(cacheDir);
            byte[] k=bytes(1024,1), r=bytes(2048,2);
            kernelSpec=installSpec("Image",k); rootSpec=installSpec("root.zst",r);
            broker=new TaskBroker(transferDir,(inputs,stop)->{
                factoryCalls.incrementAndGet();
                FakeEngine e=new FakeEngine();
                if(response!=null)e.response=response;
                if(exportData!=null)e.exportData=exportData;
                e.delayMs=delayMs;
                engineConfig.accept(e);
                engines.add(e);
                try { return new Guest(e,jobsDir,cache,kernelSpec,rootSpec,Collections.emptyList(),inputs); }
                catch (RuntimeException x) { throw x; }
            },pressure::get);
        }
        public Fixture(Path dir)throws Exception{this(dir,null,null,0);}
        private Cache.Spec installSpec(String name,byte[] data)throws Exception{
            String hash=sha256(data);
            Files.write(cacheDir.resolve(hash),data);
            return new Cache.Spec(name,data.length,hash);
        }
        public long stagingFiles()throws IOException{
            try(var s=Files.list(transferDir)){return s.count();}
        }
        public FakeEngine lastEngine(){synchronized(engines){return engines.isEmpty()?null:engines.get(engines.size()-1);}}
        @Override public void close(){try{broker.close();}catch(Exception ignored){}}
    }

    public static JSONObject cmd(TaskBroker broker,String op,String session,JSONObject extra,BooleanSupplier cancel){
        try{
            JSONObject q=new JSONObject(); q.put("ubuntu",op); q.put("session",session);
            if(extra!=null){
                java.util.Iterator<?> it=extra.keys();
                while(it.hasNext()){String k=(String)it.next(); q.put(k,extra.get(k));}
            }
            return broker.command(q,cancel);
        }catch(Exception e){throw new RuntimeException(e);}
    }
    public static JSONObject obj(Object... pairs){
        try{
            JSONObject o=new JSONObject();
            for(int i=0;i<pairs.length;i+=2)o.put((String)pairs[i],pairs[i+1]);
            return o;
        }catch(Exception e){throw new RuntimeException(e);}
    }
    public static JSONArray arr(Object... values){
        try{JSONArray a=new JSONArray(); for(Object v:values)a.put(v); return a;}catch(Exception e){throw new RuntimeException(e);}
    }
    public static JSONObject inputs1(String alias,String title,long size){
        return obj("alias",alias,"title",title,"size",size);
    }
    public static JSONArray arrOf(JSONObject... rows){
        JSONArray a=new JSONArray(); for(JSONObject r:rows)a.put(r); return a;
    }
    public static String text(String op,JSONObject args){
        return obj("name",op,"args",args).toString();
    }
    public static JSONObject open(TaskBroker b,String task,String lease,JSONArray inputs){
        return cmd(b,"open",task,obj("inputs",inputs),()->false);
    }
    public static JSONObject plan(TaskBroker b,String task,String lease,String digest,String approval,String mode,String text,int timeoutMs){
        return cmd(b,"plan",task,obj("lease",lease,"digest",digest,"approval",approval,"mode",mode,"text",text,"timeoutMs",timeoutMs),()->false);
    }
    public static JSONObject run(TaskBroker b,String task,String lease,String approval,String text,int timeoutMs){
        return cmd(b,"run",task,obj("lease",lease,"approval",approval,"text",text,"timeoutMs",timeoutMs),()->false);
    }
    public static JSONObject take(TaskBroker b,String task,String lease,String approval,long offset){
        return cmd(b,"take",task,obj("lease",lease,"approval",approval,"offset",offset),()->false);
    }
    public static JSONObject release(TaskBroker b,String task,String lease){
        return cmd(b,"release",task,obj("lease",lease),()->false);
    }
    public static JSONObject status(TaskBroker b,String task){
        return cmd(b,"status",task,new JSONObject(),()->false);
    }
    public static String openLease(TaskBroker b,String task,JSONArray inputs)throws Exception{
        JSONObject r=open(b,task,"",inputs);
        check(r.optBoolean("ok"),"open failed: "+r);
        return r.getString("lease");
    }
    public static void approve(TaskBroker b,String task,String id)throws Exception{
        Map<String,String> review=b.review(task,id);
        b.approve(task,id,review.get("proof"));
    }
    public static byte[] readAll(TaskBroker b,String task,String lease,String approval,int bytes)throws Exception{
        byte[] out=new byte[bytes]; int pos=0;
        while(pos<bytes){
            JSONObject r=take(b,task,lease,approval,pos);
            check(r.optBoolean("ok"),"take failed at "+pos+": "+r);
            byte[] part=parseData(r.getString("data"));
            checkEq(part.length,Math.min(49152,bytes-pos),"take_len");
            System.arraycopy(part,0,out,pos,part.length);
            pos+=part.length;
        }
        return out;
    }
    public interface Consumer<T>{void accept(T value);}
}
