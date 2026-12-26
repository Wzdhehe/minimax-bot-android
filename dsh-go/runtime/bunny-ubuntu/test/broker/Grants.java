// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

/** Native policy fixture. No VM or UI simulation is claimed as a device result. */
public final class Grants {
    static void check(boolean b){if(!b)throw new AssertionError();}
    static final String EMPTY="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    static void delayedWatch() throws Exception {
        Object monitor=new Object();
        List<String> stopped=new ArrayList<>();
        for(boolean cancel:new boolean[]{false,true}){
            CountDownLatch checked=new CountDownLatch(1);
            TaskBroker.RunWatch old=new TaskBroker.RunWatch(monitor,()->{
                checked.countDown();
                return cancel;
            },0,stopped::add);
            Thread tick=new Thread(old);
            synchronized(monitor){
                tick.start();
                check(checked.await(5,TimeUnit.SECONDS));
                old.disarm(); // successful commit while tick waits for the broker
            }
            tick.join(5000);
            check(!tick.isAlive() && stopped.isEmpty());
            TaskBroker.RunWatch current=new TaskBroker.RunWatch(monitor,()->cancel,0,stopped::add);
            old.run();
            current.run();
            current.run();
            check(stopped.equals(List.of(cancel?"cancelled":"timeout")));
            stopped.clear();
        }
    }
    static void appendAfterApproval() throws Exception {
        Path dir=Files.createTempDirectory("guest-append");
        Cache cache=new Cache(dir);
        var image=new Cache.Spec("Image",2,CacheTest.sha("42".getBytes()));
        var root=new Cache.Spec("root.zst",2,image.sha256);
        cache.install(image,()->new java.io.ByteArrayInputStream("42".getBytes()),()->false);
        var writes=new java.io.ByteArrayOutputStream();
        var engine=new Guest.Engine(){
            public void start(Path k,Path r){check(writes.size()==0);}
            public java.io.InputStream output(){
                return new java.io.ByteArrayInputStream(
                    "BUNNY2\nACK\n=NDI=\nEND\nACK\nIMPORTED\nACK\n=NDM=\nEND\n".getBytes());
            }
            public java.io.OutputStream input(){return writes;}
            public void stop(){}
        };
        try(TaskBroker b=new TaskBroker(dir,(files,stop)->new Guest(engine,dir,cache,image,root,List.of(),files))){
            String task="task",id="perm_01234567";
            JSONObject q=new JSONObject().put("session",task).put("ubuntu","open").put("inputs",new JSONArray());
            q.put("lease",b.command(q,()->false).getString("lease"));
            q.put("ubuntu","plan").put("mode","auto").put("approval",id).put("digest",EMPTY)
                .put("timeoutMs",10000).put("text","{\"name\":\"python\",\"args\":{}}");
            check(b.command(q,()->false).getBoolean("ok"));
            String proof=b.review(task,id).get("proof");
            b.grantTask(task,id,proof,"auto");
            check(b.command(q.put("ubuntu","run"),()->false).getInt("bytes")==2);
            check(b.command(q.put("ubuntu","take").put("offset",0),()->false).getString("data").equals("NDI="));
            q.put("inputs",new JSONArray().put(new JSONObject().put("alias","new.csv").put("title","new.csv").put("size",2)));
            check(b.command(q.put("ubuntu","extend"),()->false).getBoolean("ok"));
            check(b.command(q.put("ubuntu","append").put("data","NDI="),()->false).getInt("offset")==2);
            id="perm_01234568";
            check(b.command(q.put("ubuntu","plan").put("digest",image.sha256).put("approval",id),()->false).getBoolean("ok"));
            check(!b.automatic(task,id,"auto"));
            check(b.review(task,id).get("text").contains("new.csv"));
            try{b.approve(task,id,proof);throw new AssertionError();}catch(java.io.IOException expected){}
            check(!b.command(q.put("ubuntu","run"),()->false).getBoolean("ok"));
            check(!writes.toString().contains("@new.csv"));
            b.approve(task,id,b.review(task,id).get("proof"));
            check(b.command(q,()->false).getInt("bytes")==2);
            check(writes.toString().contains("@new.csv 2 "+image.sha256+"\n+NDI=\n"));
            check(b.command(q.put("ubuntu","take"),()->false).getString("data").equals("NDM="));
            check(b.command(q.put("ubuntu","extend"),()->false).getString("error").equals("duplicate_alias"));
        }finally{Files.delete(dir.resolve(image.sha256));Files.delete(dir);}
    }
    public static void main(String[] args)throws Exception{
        delayedWatch();
        appendAfterApproval();
        check(!TaskBroker.pressureEvictable(29999,false,false));
        check(!TaskBroker.pressureEvictable(30001,true,false));
        check(!TaskBroker.pressureEvictable(30001,false,true));
        check(TaskBroker.pressureEvictable(30000,false,false));
        Path root=Files.createTempDirectory("grant-test");
        try(TaskBroker low=new TaskBroker(root,(i,c)->{throw new AssertionError();},()->true)){
            JSONObject q=new JSONObject().put("session","taskA").put("ubuntu","open").put("inputs",new JSONArray());
            check(low.command(q,()->false).getString("error").equals("memory_pressure"));
            check(!low.occupied());
        }
        try(TaskBroker broker=new TaskBroker(root,(i,c)->{throw new AssertionError();})){
            String task="taskA", full="bypassPermissions";
            JSONObject q=new JSONObject().put("session",task).put("ubuntu","open").put("inputs",new JSONArray());
            String lease=broker.command(q,()->false).getString("lease");
            q.put("lease",lease).put("ubuntu","plan").put("timeoutMs",10000).put("digest",EMPTY);
            String[] ops={"python","bash","python","skill","bash","python","bash","python","read"};
            String[] modes={"auto","auto","auto","auto",full,full,full,"default",full};
            boolean[] auto={false,false,false,false,false,true,false,false,false};
            for(int i=0;i<ops.length;i++){
                String id="perm_98765432"+i;
                q.put("approval",id).put("mode",modes[i]).put("text",new JSONObject()
                    .put("name",ops[i]).put("args",new JSONObject()).toString());
                check(broker.command(q,()->false).getBoolean("ok"));
                Map<String,String> preview=broker.review(task,id);
                check(broker.automatic(task,id,modes[i])==auto[i]);
                if(i==0 || i==4)broker.grantTask(task,id,preview.get("proof"),modes[i]);
                if(i==5)broker.revoke(task,id);
                if(i==3||i==7){
                    try{broker.grantTask(task,id,preview.get("proof"),full);throw new AssertionError();}
                    catch(java.io.IOException expected){check(expected.getMessage().equals("manual_only"));}
                }
                if(i==1)check(!broker.automatic(task,id,full));
            }
        }finally{Files.delete(root);}
        System.out.println("PASS native scoped consent, revocation, downgrade and manual-only actions");
    }
}
