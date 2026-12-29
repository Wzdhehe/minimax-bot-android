// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import android.content.Context;
import android.app.ActivityManager;
import android.os.Build;
import android.os.Process;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.function.BooleanSupplier;
import java.util.zip.ZipFile;
import org.json.JSONObject;

/** Shared in Main only. Never load QEMU, open app data, or run callbacks in the service. */
public final class UbuntuHost {
    private static TaskBroker current;
    private static volatile String last="";
    private UbuntuHost(){}
    private static Path root(Context c) throws IOException {
        Path dir=c.getNoBackupFilesDir().toPath().resolve("ubuntu-v2");
        if(Files.isSymbolicLink(dir)) throw new IOException("unsafe_directory");
        return dir;
    }
    // Main is the sole writer. A zero-byte opt-out marker survives process
    // death and app updates but is not restored from another device's backup.
    private static Boolean allowed;
    private static Path marker(Context c){
        return c.getNoBackupFilesDir().toPath().resolve("ubuntu-disabled");
    }
    private static boolean enabled(Context c){
        if(allowed==null)allowed=Files.notExists(marker(c),LinkOption.NOFOLLOW_LINKS);
        return allowed;
    }
    private static void configure(Context c,boolean enable) throws IOException {
        if(enabled(c)==enable)return;
        synchronized(current==null ? UbuntuHost.class : current){
            if(current!=null && current.occupied())throw new IOException("busy");
            persist(c,enable);
        }
    }
    private static void persist(Context c,boolean enable) throws IOException {
        if(enable)Files.delete(marker(c));
        else Files.createFile(marker(c));
        allowed=enable;
        // A command which already obtained the old reference either opened a
        // slot before this change (busy) or must see a closed broker.
        shutdown();
        last="";
    }
    private static String checkedApk;
    private static void checkBundle(Context c) throws IOException {
        if(!c.getPackageName().endsWith(".bunny.preview") || Build.VERSION.SDK_INT<29 ||
            !Process.is64Bit() || !Build.SUPPORTED_ABIS[0].equals("arm64-v8a")
            || Process.myUid()!=c.getApplicationInfo().uid)throw new IOException("unsupported_device");
        String path=c.getApplicationInfo().sourceDir;
        if(!path.equals(checkedApk)){
            try(ZipFile apk=new ZipFile(path)){
                for(String name:new String[]{"assets/ubuntu/boot.json","assets/ubuntu/root.dat",
                    "assets/ubuntu/kernel.dat","lib/arm64-v8a/libbunny_vm_bridge.so","lib/arm64-v8a/libbunny-qemu.so"})
                    if(apk.getEntry(name)==null)throw new IOException("not_bundled");
            }
            checkedApk=path;
        }
    }
    // A capability query must not initialize transfer/cache directories, bind a
    // service or retain a worker. Synchronize with open and shutdown.
    private static synchronized TaskBroker broker(Context c,boolean probe) throws Exception {
        checkBundle(c);
        if(current==null && !probe){
            Context app=c.getApplicationContext();
            ActivityManager am=c.getApplicationContext().getSystemService(ActivityManager.class);
            current=new TaskBroker(Cache.directory(root(c)).resolve("transfer"),(inputs,stop)->{
                if(stop.getAsBoolean())throw new InterruptedIOException("cancelled");
                return new WorkerClient(app).begin(inputs,stop);
            },()->{
                if(am==null)return false;
                ActivityManager.MemoryInfo info=new ActivityManager.MemoryInfo();
                am.getMemoryInfo(info);
                return info.lowMemory;
            });
        }
        return current;
    }
    private static String reason(Exception e){
        return "unsupported_device".equals(e.getMessage())?"unsupported_device":
            "not_bundled".equals(e.getMessage())?"not_bundled":"invalid_bundle";
    }
    public static JSONObject command(Context c,JSONObject body,BooleanSupplier cancelled) {
        try {
            String op=body.optString("ubuntu");
            TaskBroker b;
            synchronized(UbuntuHost.class){
                if(!enabled(c)){
                    if(op.equals("status"))return TaskBroker.idleStatus(body).put("available",false);
                    return new JSONObject().put("ubuntu",true).put("ok",false).put("error","disabled");
                }
                b=broker(c,!op.equals("open"));
            }
            if(b==null){
                JSONObject idle=TaskBroker.idleStatus(body);
                if(op.equals("status") || !idle.optBoolean("ok"))return idle;
                return idle.put("ok",false).put("error","workspace_lost");
            }
            JSONObject r=b.command(body,cancelled);
            if(!r.optBoolean("ok"))last=r.optString("error","worker_failed");
            else if("run".equals(body.optString("ubuntu")))last="";
            return r;
        } catch(Exception e) {
            try{return new JSONObject().put("ubuntu",true).put("ok",false).put("error",reason(e));}
            catch(Exception impossible){throw new AssertionError(impossible);}
        }
    }
    /** Only called via the UI platform channel. Never route these names through command. */
    public static synchronized Map<String,Object> control(Context c,String op,String session,String id,String proof,String mode) throws Exception {
        Map<String,Object> m=new HashMap<>();
        if(op.equals("enable") || op.equals("disable")){
            configure(c,op.equals("enable"));
            op="status";
        }
        m.put("enabled",enabled(c));
        TaskBroker b;
        if(current==null && (op.equals("automatic") || op.equals("grantTask") || op.equals("review") || op.equals("approve") || op.equals("revoke")))
            throw new IOException("approval_expired");
        try { b=broker(c,true); }
        catch(Exception e){
            if(!"status".equals(op) && !"capability".equals(op))throw e;
            m.put("available",false); m.put("error",reason(e));return m;
        }
        switch(op){
            case "review": m.putAll(b.review(session,id));return m;
            case "automatic": m.put("approved",b.automatic(session,id,mode));return m;
            case "grantTask": b.grantTask(session,id,proof,mode);return m;
            case "approve": b.approve(session,id,proof);return m;
            case "revoke": b.revoke(session,id);return m;
            case "release": if(b!=null)b.release();break;
            case "clear":
                Path cache=root(c).resolve("cache");
                if(b==null)TaskBroker.clearIdleCache(cache);
                else b.clearCache(cache);
                break;
            case "capability": m.put("available",true);return m;
            case "status": break;
            default: throw new IOException("unknown_operation");
        }
        long bytes=0;
        for(String name:Arrays.asList("cache","transfer")){
            Path dir=root(c).resolve(name);
            if(!Files.isDirectory(dir,LinkOption.NOFOLLOW_LINKS))continue;
            try(DirectoryStream<Path> rows=Files.newDirectoryStream(dir)){
                for(Path row:rows){
                    if(!Files.isRegularFile(row,LinkOption.NOFOLLOW_LINKS))continue;
                    bytes+=Files.size(row);
                }
            }
        }
        m.put("available",true);m.put("running",b!=null && b.running());m.put("occupied",b!=null && b.occupied());
        m.put("bytes",bytes);m.put("error",last);m.put("ubuntu","24.04.5");m.put("python","3.12.15");
        return m;
    }
    public static synchronized void shutdown(){
        if(current!=null)current.close();
        current=null;
    }
}
