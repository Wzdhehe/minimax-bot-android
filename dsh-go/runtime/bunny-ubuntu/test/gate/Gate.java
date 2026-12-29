// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;
import android.content.Context;
import java.nio.file.*;
import java.io.*;
import java.util.*;
import java.util.zip.*;
import org.json.*;
import static bunny.ubuntu.Grants.check;

public class Gate {
    static Context c=new Context();
    static String id="perm_01234567";
    static JSONObject q=new JSONObject();
    static JSONObject send(String op)throws Exception {
        return UbuntuHost.command(c,q.put("ubuntu",op),()->false);
    }
    static Map<String,Object> ui(String op)throws Exception {
        return UbuntuHost.control(c,op,"task",id,"","default");
    }
    static void busy()throws Exception {
        try{ui("disable");throw new AssertionError();}
        catch(IOException e){check("busy".equals(e.getMessage()));}
    }
    static void race()throws Exception {
        for(int i=0;i<32;i++){
            var attempt=new java.util.concurrent.FutureTask<>(()->send("open"));
            new Thread(attempt).start();
            boolean disabled;
            try {ui("disable");disabled=true;}
            catch(IOException e){check("busy".equals(e.getMessage()));disabled=false;}
            check(attempt.get().getBoolean("ok")!=disabled);
            if(disabled)ui("enable");else ui("release");
        }
    }
    static void plan()throws Exception {
        q.put("approval",id).put("digest",Grants.EMPTY).put("timeoutMs",120000)
            .put("text",new JSONObject().put("name","python").put("args",new JSONObject()
                .put("code",id.endsWith("9")?"import time; time.sleep(15)":"print(6*7)")).toString());
        check(send("plan").getBoolean("ok"));
        String proof=(String)ui("review").get("proof");
        UbuntuHost.control(c,"approve","task",id,proof,"default");
    }
    public static void main(String[] args)throws Exception {
        Path dir=c.getNoBackupFilesDir().toPath();
        Path apk=dir.resolve("app.apk");
        c.sourceDir=apk.toString();
        q.put("offset",0).put("session","task").put("inputs",new JSONArray());
        try {
            if(args[0].equals("restart")){
                check(Boolean.FALSE.equals(ui("status").get("enabled")));
                check(!send("status").getBoolean("available"));
                check(send("open").getString("error").equals("disabled"));
                check(Boolean.TRUE.equals(ui("enable").get("enabled")));
                check(send("status").getBoolean("available"));
                System.out.println("restart passed");
                return;
            }
            Files.writeString(apk,"broken");
            check(!send("status").getBoolean("ok"));
            try(var out=new ZipOutputStream(Files.newOutputStream(apk))){
                for(String s:List.of("assets/ubuntu/boot.json","assets/ubuntu/root.dat","assets/ubuntu/kernel.dat",
                        "lib/arm64-v8a/libbunny_vm_bridge.so","lib/arm64-v8a/libbunny-qemu.so"))
                    out.putNextEntry(new ZipEntry(s));
            }
            for(int i=0;i<6;i++){
                long t=System.nanoTime();
                for(int j=0;j<1000;j++)check(send("status").getBoolean("available"));
                System.out.printf("1000 status %.3f ms%n",(System.nanoTime()-t)/1e6);
            }
            check(!Files.exists(dir.resolve("ubuntu-v2")));
            check(!send("release").getBoolean("ok"));
            System.out.println("late release created directory="+Files.exists(dir.resolve("ubuntu-v2")));
            check(!Files.exists(dir.resolve("ubuntu-v2")));
            check(Boolean.TRUE.equals(ui("status").get("enabled")));
            race();
            check(!UbuntuHost.command(c,q.put("ubuntu","open"),()->true).getBoolean("ok"));
            q.put("lease",send("open").getString("lease"));
            busy();
            plan();
            busy();
            check(c.reads==0 && IsolatedEngine.starts==0);
            if(!System.getProperty("qemu").isEmpty()){
                for(int i=0;i<2;i++){
                    if(i>0){id="perm_01234568";plan();}
                    var reply=send("run");
                    if(!reply.getBoolean("ok"))throw new AssertionError(reply);
                    busy();
                    String result=new String(Base64.getDecoder().decode(send("take").getString("data")));
                    if(!result.contains("42"))throw new AssertionError(result);
                }
                check(IsolatedEngine.starts==1 && IsolatedEngine.boots==1);
                id="perm_01234569";plan();
                long start=System.nanoTime();
                var cancelled=UbuntuHost.command(c,q.put("ubuntu","run"),()->System.nanoTime()-start>=500000000L);
                long elapsed=(System.nanoTime()-start)/1000000;
                check(cancelled.getString("error").equals("cancelled") && elapsed<5000);
                check(Boolean.FALSE.equals(ui("status").get("occupied")));
                System.out.println("cancel at +500 ms, returned +"+elapsed+" ms");
            }
            ui("release");
            check(Boolean.FALSE.equals(ui("disable").get("enabled")));
            check(!send("status").getBoolean("available"));
            for(String op:List.of("open","extend","append","plan","run","take","enable"))
                check(send(op).getString("error").equals("disabled"));
            ui("enable");
            check(!send("run").getBoolean("ok"));
            try{ui("review");throw new AssertionError();}catch(IOException expected){}
            ui("disable");
            System.out.println("start calls="+IsolatedEngine.starts+" boots="+IsolatedEngine.boots+" asset reads="+c.reads);
        } finally {UbuntuHost.shutdown();}
    }
}
