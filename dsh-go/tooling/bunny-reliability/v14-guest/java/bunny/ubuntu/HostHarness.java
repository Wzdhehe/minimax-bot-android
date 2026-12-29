// SPDX-License-Identifier: AGPL-3.0-only
// Real UbuntuHost/WorkerClient/IsolatedEngine sources + Android stubs + synthetic APK/assets.
package bunny.ubuntu;
import android.app.ActivityManager;
import android.content.*;
import android.content.pm.ApplicationInfo;
import android.content.res.AssetManager;
import android.os.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.atomic.*;
import java.util.zip.*;
import org.json.*;

import static bunny.ubuntu.TestSupport.*;

public class HostHarness {
    static Path work;
    static Path makeApk(boolean complete)throws Exception{
        Path apk=work.resolve("test-"+(complete?"full":"missing")+".apk");
        try(ZipOutputStream z=new ZipOutputStream(Files.newOutputStream(apk))){
            String[] names={"assets/ubuntu/boot.json","assets/ubuntu/root.dat","assets/ubuntu/kernel.dat",
                "lib/arm64-v8a/libbunny_vm_bridge.so"};
            List<String> all=new ArrayList<>(Arrays.asList(names));
            if(complete)all.add("lib/arm64-v8a/libbunny-qemu.so");
            for(String n:all){z.putNextEntry(new ZipEntry(n));z.write(n.getBytes(StandardCharsets.UTF_8));z.closeEntry();}
        }
        return apk;
    }
    static class TestAssets extends AssetManager{
        final Map<String,byte[]> files=new HashMap<>();
        final AtomicInteger opens=new AtomicInteger();
        TestAssets put(String name,String body){files.put(name,body.getBytes(StandardCharsets.UTF_8));return this;}
        @Override public InputStream open(String name)throws IOException{
            opens.incrementAndGet();
            byte[] b=files.get(name);
            if(b==null)throw new FileNotFoundException(name);
            return new ByteArrayInputStream(b);
        }
    }
    static class TestContext extends Context{
        String pkg="ai.minimax.bunny.preview";
        ApplicationInfo info=new ApplicationInfo();
        Path noBackup;
        final AtomicInteger noBackupCalls=new AtomicInteger();
        final AtomicInteger systemServiceCalls=new AtomicInteger();
        final AtomicInteger bindCalls=new AtomicInteger();
        final AtomicInteger unbindCalls=new AtomicInteger();
        final AtomicInteger assetCalls=new AtomicInteger();
        final TestAssets assets=new TestAssets();
        volatile boolean bindResult=false;
        volatile IBinder connectedBinder;
        volatile ServiceConnection lastConn;
        volatile boolean lowMemory=false;
        TestContext(Path dir)throws Exception{
            noBackup=dir.resolve("no_backup");
            Files.createDirectories(noBackup);
            info.uid=10001;
            info.sourceDir=makeApk(true).toString();
        }
        @Override public File getNoBackupFilesDir(){noBackupCalls.incrementAndGet();return noBackup.toFile();}
        @Override public String getPackageName(){return pkg;}
        @Override public ApplicationInfo getApplicationInfo(){return info;}
        @Override public Context getApplicationContext(){return this;}
        @Override public AssetManager getAssets(){assetCalls.incrementAndGet();return assets;}
        @Override @SuppressWarnings("unchecked") public <T> T getSystemService(Class<T> cls){
            systemServiceCalls.incrementAndGet();
            if(cls==ActivityManager.class)return (T)new ActivityManager(){
                @Override public void getMemoryInfo(MemoryInfo mi){mi.lowMemory=lowMemory;}
            };
            return null;
        }
        @Override public boolean bindIsolatedService(Intent service,int flags,String instanceName,
                java.util.concurrent.Executor executor,ServiceConnection conn){
            bindCalls.incrementAndGet();lastConn=conn;
            if(!bindResult)return false;
            ComponentName name=new ComponentName(this,WorkerService.class);
            executor.execute(()->conn.onServiceConnected(name,connectedBinder));
            return true;
        }
        @Override public void unbindService(ServiceConnection conn){unbindCalls.incrementAndGet();}
        @Override public java.util.concurrent.Executor getMainExecutor(){return Runnable::run;}
    }
    static String bootJson(String abi,int format,Map<String,String[]> files)throws Exception{
        JSONObject root=new JSONObject();root.put("format",format);root.put("abi",abi);
        JSONObject fs=new JSONObject();
        for(var e:files.entrySet()){
            JSONObject row=new JSONObject();row.put("bytes",Long.parseLong(e.getValue()[0]));row.put("sha256",e.getValue()[1]);
            fs.put(e.getKey(),row);
        }
        root.put("files",fs);return root.toString();
    }
    static String hash(char c){return String.valueOf(c).repeat(64);}
    static void resetDevice(){
        Build.VERSION.SDK_INT=35;Build.SUPPORTED_ABIS=new String[]{"arm64-v8a"};
        android.os.Process.is64BitOverride=null;android.os.Process.myUidValue=10001;android.os.Process.isIsolatedValue=false;
        Parcel.nextInt=0;
    }
    static boolean zeroBootAndHost(Path dir)throws Exception{
        work=dir;
        resetDevice();
        UbuntuHost.shutdown();
        TestContext ctx=new TestContext(dir);
        JSONObject status=UbuntuHost.command(ctx,obj("ubuntu","status","session","chat-1"),()->false);
        check(status.optBoolean("ok"),"status ok "+status);
        checkEq(status.getBoolean("available"),true,"available");
        checkEq(status.optBoolean("occupied"),false,"occupied");
        checkEq(status.optString("lease"),"","lease");
        checkEq(status.getInt("inputs"),0,"inputs");
        checkEq(ctx.noBackupCalls.get(),0,"status no noBackupFilesDir");
        checkEq(ctx.systemServiceCalls.get(),0,"status no ActivityManager");
        checkEq(ctx.bindCalls.get(),0,"status no bind");
        checkEq(ctx.assetCalls.get(),0,"status no assets");
        check(!Files.exists(dir.resolve("no_backup/ubuntu-v2")),"status did not create ubuntu-v2");
        JSONObject bad=UbuntuHost.command(ctx,obj("ubuntu","status","session","bad session!"),()->false);
        checkEq(bad.optString("error"),"invalid_session","bad status session");
        checkEq(ctx.noBackupCalls.get(),0,"bad status no dirs");
        Map<String,Object> cs=UbuntuHost.control(ctx,"status",null,null,null,null);
        checkEq(cs.get("available"),true,"control available");
        checkEq(cs.get("running"),false,"control running");
        checkEq(cs.get("occupied"),false,"control occupied");
        checkEq(cs.get("error"),"","control error");
        checkEq(cs.get("ubuntu"),"24.04.5","control ubuntu");
        checkEq(cs.get("python"),"3.12.15","control python");
        checkEq(ctx.bindCalls.get(),0,"control status no bind");
        checkEq(ctx.assetCalls.get(),0,"control status no assets");
        checkEq(ctx.systemServiceCalls.get(),0,"control status no ActivityManager");
        check(!Files.exists(dir.resolve("no_backup/ubuntu-v2/cache")),"control status no cache dir");
        check(!Files.exists(dir.resolve("no_backup/ubuntu-v2/transfer")),"control status no transfer dir");
        for(String op:new String[]{"review","approve","automatic","grantTask","revoke"}){
            try{UbuntuHost.control(ctx,op,"s","perm_01234567","p","auto");throw new AssertionError("control "+op+" accepted");}
            catch(IOException e){checkEq(e.getMessage(),"approval_expired","control "+op+" no broker");}
        }
        checkEq(ctx.bindCalls.get(),0,"approval reject no bind");
        int dirBefore=ctx.noBackupCalls.get();
        ctx.pkg="com.example.other";
        JSONObject unsupported=UbuntuHost.command(ctx,obj("ubuntu","status","session","s"),()->false);
        checkEq(unsupported.optString("error"),"unsupported_device","unsupported package");
        checkEq(ctx.noBackupCalls.get(),dirBefore,"unsupported no dirs");
        ctx.pkg="ai.minimax.bunny.preview";
        Build.SUPPORTED_ABIS=new String[]{"x86_64"};
        checkEq(UbuntuHost.command(ctx,obj("ubuntu","status","session","s"),()->false).optString("error"),"unsupported_device","unsupported abi");
        resetDevice();
        ctx.info.sourceDir=makeApk(false).toString();
        JSONObject missing=UbuntuHost.command(ctx,obj("ubuntu","status","session","s"),()->false);
        checkEq(missing.optString("error"),"not_bundled","missing bundle");
        checkEq(ctx.noBackupCalls.get(),dirBefore,"missing bundle no dirs");
        ctx.info.sourceDir=makeApk(true).toString();
        JSONObject open=UbuntuHost.command(ctx,obj("ubuntu","open","session","task-1","inputs",new JSONArray()),()->false);
        check(open.optBoolean("ok"),"host open "+open);
        String lease=open.getString("lease");
        checkEq(UbuntuHost.command(ctx,obj("ubuntu","status","session","task-1"),()->false).optString("lease"),lease,"host status lease");
        try{UbuntuHost.control(ctx,"review","task-1","perm_missing01","","default");throw new AssertionError("review without plan accepted");}
        catch(IOException e){checkEq(e.getMessage(),"approval_expired","review without plan");}
        checkEq(ctx.bindCalls.get(),0,"host open/status/release no bind");
        checkEq(ctx.assetCalls.get(),0,"host open/status/release no assets");
        JSONObject rel=UbuntuHost.command(ctx,obj("ubuntu","release","session","task-1","lease",lease),()->false);
        check(rel.optBoolean("ok"),"host release "+rel);
        UbuntuHost.shutdown();
        return true;
    }
    interface Throwing{void run()throws Exception;}
    static void expectIOExceptionMsg(String code,Throwing r,String what)throws Exception{
        try{r.run();}catch(IOException e){checkEq(e.getMessage(),code,what);return;}
        throw new AssertionError(what+": expected IOException "+code);
    }
    static void workerClientScenario(Path dir)throws Exception{
        work=dir;resetDevice();UbuntuHost.shutdown();
        Path root=dir.resolve("wc");Files.createDirectories(root);
        TestContext ctx=new TestContext(root);
        Build.VERSION.SDK_INT=28;
        expectIOExceptionMsg("unsupported_host",()->new WorkerClient(ctx),"sdk 28");
        resetDevice();
        Build.SUPPORTED_ABIS=new String[]{"x86_64"};
        expectIOExceptionMsg("unsupported_host",()->new WorkerClient(ctx),"non arm64");
        resetDevice();
        android.os.Process.myUidValue=20002;
        expectIOExceptionMsg("unsupported_host",()->new WorkerClient(ctx),"uid mismatch");
        resetDevice();
        checkEq(ctx.assetCalls.get(),0,"unsupported host read no assets");
        String good=bootJson("arm64-v8a",3,Map.of("Image",new String[]{"1024",hash('a')},"root.zst",new String[]{"2048",hash('b')}));
        ctx.assets.put("ubuntu/boot.json",bootJson("arm64-v8a",3,Map.of("Image",new String[]{"1024",hash('a')})));
        expectIOExceptionMsg("invalid_format",()->new WorkerClient(ctx),"one file catalog");
        ctx.assets.put("ubuntu/boot.json",bootJson("arm64-v8a",2,Map.of("Image",new String[]{"1024",hash('a')},"root.zst",new String[]{"2048",hash('b')})));
        expectIOExceptionMsg("invalid_format",()->new WorkerClient(ctx),"format 2");
        ctx.assets.put("ubuntu/boot.json",bootJson("x86_64",3,Map.of("Image",new String[]{"1024",hash('a')},"root.zst",new String[]{"2048",hash('b')})));
        expectIOExceptionMsg("invalid_abi",()->new WorkerClient(ctx),"bad abi catalog");
        ctx.assets.put("ubuntu/boot.json",bootJson("arm64-v8a",3,Map.of("Image",new String[]{"1024",hash('a')},"root.zst",new String[]{"2048",hash('b')},"extra.whl",new String[]{"10",hash('c')})));
        expectIOExceptionMsg("invalid_format",()->new WorkerClient(ctx),"three file catalog");
        ctx.assets.put("ubuntu/boot.json",good);
        int beforeOpen=ctx.assetCalls.get();
        WorkerClient wc=new WorkerClient(ctx);
        checkEq(ctx.assetCalls.get(),beforeOpen+1,"constructor reads only boot.json");
        check(Files.isDirectory(root.resolve("no_backup/ubuntu-v2/cache")),"worker cache dir created");
        check(Files.isDirectory(root.resolve("no_backup/ubuntu-v2/jobs")),"worker jobs dir created");
        checkEq(ctx.bindCalls.get(),0,"worker constructor no bind");
        expectIOExceptionMsg("cancelled",()->wc.begin(Collections.emptyList(),()->true),"begin stop");
        checkEq(ctx.assetCalls.get(),beforeOpen+1,"cancelled begin reads no kernel/root");
        Guest g=wc.begin(Collections.emptyList(),()->false);
        check(g!=null,"worker begin returns guest");
        checkEq(ctx.bindCalls.get(),0,"begin does not bind until boot");
        checkEq(ctx.assetCalls.get(),beforeOpen+1,"begin does not open boot assets");
        g.close();
        checkEq(ctx.bindCalls.get(),0,"closing unstarted guest doesn't bind");
    }
    static void isolatedEngineScenario(Path dir)throws Exception{
        work=dir;resetDevice();UbuntuHost.shutdown();
        Path root=dir.resolve("iso");Files.createDirectories(root);
        Path cacheDir=root.resolve("cache");Files.createDirectories(cacheDir);
        Cache cache=new Cache(cacheDir);
        byte[] kd=bytes(1024,1),rd=bytes(2048,2);
        Cache.Spec ks=new Cache.Spec("Image",kd.length,sha256(kd));
        Cache.Spec rs=new Cache.Spec("root.zst",rd.length,sha256(rd));
        Path kf=cache.install(ks,()->new ByteArrayInputStream(kd),()->false);
        cache.install(rs,()->new ByteArrayInputStream(rd),()->false);
        TestContext ctx=new TestContext(root);
        IsolatedEngine mainEngine=new IsolatedEngine(ctx);
        expectIOExceptionMsg("io_thread_required",()->mainEngine.start(kf,kf),"main looper");
        checkEq(ctx.bindCalls.get(),0,"main looper no bind");
        AtomicReference<Throwable> failure=new AtomicReference<>();
        Thread t=new Thread(()->{
            try{
                Looper.detachCurrentThread();
                ctx.bindResult=false;
                Guest guest=new Guest(new IsolatedEngine(ctx),root.resolve("jobs"),cache,ks,rs,
                    Collections.emptyList(),Collections.emptyList());
                expectIOExceptionMsg("bind_failed",()->guest.call("{}".getBytes(),5000),"guest bind failure");
                ctx.bindResult=true;Parcel.nextInt=android.os.Process.myUid();
                ctx.connectedBinder=new IBinder(){
                    @Override public boolean transact(int code,Parcel data,Parcel reply,int flags){return true;}
                    @Override public void linkToDeath(DeathRecipient recipient,int flags){}
                };
                Guest guest2=new Guest(new IsolatedEngine(ctx),root.resolve("jobs"),cache,ks,rs,
                    Collections.emptyList(),Collections.emptyList());
                expectIOExceptionMsg("not_isolated",()->guest2.call("{}".getBytes(),5000),"same uid");
                List<Integer> codes=Collections.synchronizedList(new ArrayList<>());
                ctx.connectedBinder=new IBinder(){
                    @Override public boolean transact(int code,Parcel data,Parcel reply,int flags){
                        codes.add(code);
                        if(code==WorkerService.START&&reply!=null)reply.writeInt(20001);
                        return true;
                    }
                    @Override public void linkToDeath(DeathRecipient recipient,int flags){}
                };
                Parcel.nextInt=20001;
                IsolatedEngine e=new IsolatedEngine(ctx);
                e.start(kf,kf);
                check(e.output()!=null&&e.input()!=null,"engine streams available");
                e.booted();
                e.stop();
                check(e.dead(),"engine dead after stop");
                check(codes.contains(WorkerService.START)&&codes.contains(WorkerService.BOOTED)&&codes.contains(WorkerService.STOP),"transact codes "+codes);
                IsolatedEngine a=new IsolatedEngine(ctx);
                a.start(kf,kf);
                IsolatedEngine b=new IsolatedEngine(ctx);
                expectIOExceptionMsg("busy",()->b.start(kf,kf),"second engine busy");
                a.stop();
                b.start(kf,kf);b.stop();
                check(ctx.unbindCalls.get()>=1,"unbind called");
            }catch(Throwable x){failure.set(x);}
        });
        t.start();t.join(20000);
        if(failure.get()!=null)throw new RuntimeException(failure.get());
    }
    public static void main(String[] args)throws Exception{
        String scenario=args[0];Path dir=Paths.get(args[1]);
        if(Files.exists(dir)){try(var w=Files.walk(dir)){w.sorted(Comparator.reverseOrder()).forEach(p->{try{Files.deleteIfExists(p);}catch(IOException ignored){}});}}
        Files.createDirectories(dir);
        try{
            resetDevice();
            if("zero-boot".equals(scenario)) zeroBootAndHost(dir);
            else if("worker-client".equals(scenario)) workerClientScenario(dir);
            else if("isolated-engine".equals(scenario)) isolatedEngineScenario(dir);
            else throw new IllegalArgumentException(scenario);
        }catch(Throwable t){
            System.out.println(obj("scenario",scenario,"ok",false,"error",String.valueOf(t)).toString());
            t.printStackTrace(System.err);System.exit(1);
        }
        System.out.println(obj("scenario",scenario,"ok",true).toString());
    }
}
