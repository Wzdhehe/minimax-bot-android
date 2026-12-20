// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;
import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import org.json.JSONObject;

/** Linux test transport only. The product channel never exposes testUi or testCrash. */
public final class Host {
    interface Route extends AutoCloseable {
        JSONObject send(JSONObject q) throws Exception;
    }
    private static LinuxEngine engine;
    public static void main(String[] args) throws Exception {
        Path dir=Paths.get(args[0]);
        Smoke.cache=new Cache(dir.resolve("cache"));
        Cache.Spec kernel=Smoke.install(dir.resolve("boot/Image")),root=Smoke.install(dir.resolve("boot/root.zst"));
        try(TaskBroker b=new TaskBroker(dir.resolve("transfer"),(items,stop)->{
            engine=new LinuxEngine(Paths.get(args[1]));
            return new Guest(engine,dir.resolve("jobs"),Smoke.cache,kernel,root,Collections.emptyList(),items);
        }); Route route=Boolean.getBoolean("ubuntu.test.nativeBroker")?
            (Route)Class.forName("bunny.ubuntu.Route").getConstructor(TaskBroker.class).newInstance(b):null){
            BufferedReader in=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8));
            for(String line;(line=in.readLine())!=null;){
                JSONObject q=new JSONObject(line),reply;
                if(q.has("testUi")){
                    String task=q.getString("session"),id=q.getString("approval");
                    try{
                        var preview=b.review(task,id);
                        String mode=q.optString("mode","default");
                        boolean automatic=b.automatic(task,id,mode);
                        if(!automatic){
                            if(q.optBoolean("remember"))b.grantTask(task,id,preview.get("proof"),mode);
                            else b.approve(task,id,preview.get("proof"));
                        }
                        reply=new JSONObject().put("review",preview.get("text")).put("automatic",automatic);
                    }catch(IOException e){reply=new JSONObject().put("error",e.getMessage());}
                }else if(q.has("testCrash")){
                    engine.stop();
                    reply=new JSONObject();
                }else reply=route==null?b.command(q,()->false):route.send(q);
                System.out.println(reply);
            }
        }
    }
}
