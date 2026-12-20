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
    private static Path root(Context c){return c.getNoBackupFilesDir().toPath().resolve("ubuntu-v2");}
    private static synchronized TaskBroker broker(Context c) throws Exception {
        if(!c.getPackageName().endsWith(".bunny.preview") || Build.VERSION.SDK_INT<29 ||
            !Process.is64Bit() || !Build.SUPPORTED_ABIS[0].equals("arm64-v8a")
            || Process.myUid()!=c.getApplicationInfo().uid)throw new IOException("unsupported_device");
        if(current==null){
            try(ZipFile apk=new ZipFile(c.getApplicationInfo().sourceDir)){
                for(String name:new String[]{"assets/ubuntu/boot.json","assets/ubuntu/root.dat",
                    "assets/ubuntu/kernel.dat","lib/arm64-v8a/libbunny_vm_bridge.so","lib/arm64-v8a/libbunny-qemu.so"})
                    if(apk.getEntry(name)==null)throw new IOException("not_bundled");
            }
            WorkerClient client=new WorkerClient(c);
            ActivityManager am=c.getApplicationContext().getSystemService(ActivityManager.class);
            current=new TaskBroker(root(c).resolve("transfer"),client::begin,()->{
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
            JSONObject r=broker(c).command(body,cancelled);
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
        TaskBroker b;
        if(current==null && (op.equals("automatic") || op.equals("grantTask") || op.equals("review") || op.equals("approve") || op.equals("revoke")))
            throw new IOException("approval_expired");
        try { b=broker(c); }
        catch(Exception e){
            if(!"status".equals(op))throw e;
            m.put("available",false); m.put("error",reason(e));return m;
        }
        switch(op){
            case "review": m.putAll(b.review(session,id));return m;
            case "automatic": m.put("approved",b.automatic(session,id,mode));return m;
            case "grantTask": b.grantTask(session,id,proof,mode);return m;
            case "approve": b.approve(session,id,proof);return m;
            case "revoke": b.revoke(session,id);return m;
            case "release": b.release();break;
            case "clear": b.clearCache(root(c).resolve("cache"));break;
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
        m.put("available",true);m.put("running",b.running());m.put("occupied",b.occupied());
        m.put("bytes",bytes);m.put("error",last);m.put("ubuntu","24.04.5");m.put("python","3.12.15");
        return m;
    }
    public static synchronized void shutdown(){
        if(current!=null)current.close();
        current=null;
    }
}
