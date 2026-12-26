// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import android.content.*;
import android.os.*;
import android.os.Process;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import org.json.*;

/** Host side. No Binder handles or host paths are exposed to the model. */
public final class WorkerClient {
    // This process owns one cache. A broker can be replaced during shutdown
    // while its old IO thread is still unwinding. Never sweep a second time.
    private static boolean recovered;
    private static synchronized void recoverBeforeInstall(Cache cache) throws IOException {
        if(recovered)return;
        cache.recoverUnpacks();
        recovered=true;
    }
    private final Context context;
    private final Cache cache;
    private final Path jobs;
    private final Map<String,Cache.Spec> catalog=new HashMap<>();
    public WorkerClient(Context app)throws IOException,JSONException{
        context=app.getApplicationContext();
        if(Build.VERSION.SDK_INT<29 || !Process.is64Bit() || !Build.SUPPORTED_ABIS[0].equals("arm64-v8a")
                || Process.myUid()!=context.getApplicationInfo().uid)throw new IOException("unsupported_host");
        JSONObject boot=asset("boot.json");
        if(!"arm64-v8a".equals(boot.getString("abi")))throw new IOException("invalid_abi");
        add(boot.getJSONObject("files"));
        if(boot.getInt("format")!=3 || catalog.size()!=2)throw new IOException("invalid_format");
        if(!catalog.containsKey("Image")||!catalog.containsKey("root.zst"))throw new IOException("invalid_catalog");
        Path base=context.getNoBackupFilesDir().toPath().resolve("ubuntu-v2");
        cache=new Cache(base.resolve("cache"));
        jobs=Files.createDirectories(base.resolve("jobs"));
        JobDirectory.recover(jobs);
    }
    private JSONObject asset(String file)throws IOException,JSONException{
        try(InputStream in=context.getAssets().open("ubuntu/"+file);ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] b=new byte[8192];int n;
            while((n=in.read(b))!=-1){
                if(out.size()+n>131072)throw new IOException("invalid_catalog");
                out.write(b,0,n);
            }
            return new JSONObject(out.toString("UTF-8"));
        }
    }
    private void add(JSONObject files)throws JSONException,IOException{
        Iterator<String> names=files.keys();
        while(names.hasNext()){
            String name=names.next();JSONObject row=files.getJSONObject(name);
            Cache.Spec s=new Cache.Spec(name,row.getLong("bytes"),row.getString("sha256"));
            if(catalog.put(name,s)!=null)throw new IOException("invalid_catalog");
        }
    }
    /** IO thread only. Extract signed assets locally. Never consult a remote source. */
    public void prepare(java.util.function.BooleanSupplier stop)throws IOException{
        recoverBeforeInstall(cache);
        cache.unpack(catalog.get("Image"),catalog.get("root.zst"),
            ()->context.getAssets().open("ubuntu/kernel.dat"),
            ()->context.getAssets().open("ubuntu/root.dat"),stop);
    }
    public Guest begin(List<Guest.Input> inputs, java.util.function.BooleanSupplier stop)throws IOException{
        prepare(stop);
        Cache.check(stop);
        return new Guest(new IsolatedEngine(context),jobs,cache,catalog.get("Image"),catalog.get("root.zst"),
            Collections.emptyList(),inputs);
    }
}
