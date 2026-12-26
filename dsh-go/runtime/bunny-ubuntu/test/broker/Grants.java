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
    static void appendAfterApproval(boolean waitForIdle,boolean pressure) throws Exception {
        Path dir=Files.createTempDirectory("guest-append");
        Cache cache=new Cache(dir);
        var image=new Cache.Spec("Image",2,CacheTest.sha("42".getBytes()));
        var root=new Cache.Spec("root.zst",2,image.sha256);
        cache.install(image,()->new java.io.ByteArrayInputStream("42".getBytes()),()->false);
        var writes=new java.io.ByteArrayOutputStream();
        var stopped=new CountDownLatch(1);
        var starts=new java.util.concurrent.atomic.AtomicInteger();
        var engine=new Guest.Engine(){
            public void start(Path k,Path r){check(writes.size()==0 && starts.incrementAndGet()==1);}
            public java.io.InputStream output(){
                return new java.io.ByteArrayInputStream(
                    "BUNNY3\nACK\n=NDI=\nEND\nACK\nIMPORTED\nACK\n=NDM=\nEND\n".getBytes());
            }
            public java.io.OutputStream input(){return writes;}
            public void stop(){stopped.countDown();}
        };
        try(TaskBroker b=new TaskBroker(dir,(files,stop)->new Guest(engine,dir,cache,image,root,List.of(),files),()->pressure && starts.get()>0)){
            String task="task",id="perm_01234567";
            JSONObject q=new JSONObject().put("session",task).put("ubuntu","open").put("inputs",new JSONArray());
            var probe=new JSONObject().put("session",task).put("ubuntu","status");
            check(TaskBroker.idleStatus(probe).getString("lease").isEmpty());
            check(!TaskBroker.idleStatus(new JSONObject()).getBoolean("ok"));
            for(int n=0;n<100;n++)check(!b.command(probe,()->false).getBoolean("occupied"));
            check(!b.occupied() && !b.running());
            check(!b.command(q,()->true).getBoolean("ok") && !b.occupied());
            q.put("lease",b.command(q,()->false).getString("lease"));
            q.put("ubuntu","plan").put("mode","auto").put("approval",id).put("digest",EMPTY)
                .put("timeoutMs",10000).put("text","{\"name\":\"python\",\"args\":{}}");
            check(b.command(q,()->false).getBoolean("ok"));
            String proof=b.review(task,id).get("proof");
            check(starts.get()==0 && !b.running());
            b.grantTask(task,id,proof,"auto");
            check(starts.get()==0 && !b.running());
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
            check(writes.toString().contains("@new.csv 2 "+image.sha256+"\n42"));
            check(b.command(q.put("ubuntu","take"),()->false).getString("data").equals("NDM="));
            check(b.command(q.put("ubuntu","extend"),()->false).getString("error").equals("duplicate_alias"));
            check(starts.get()==1 && b.running());
            if(waitForIdle){
                long start=System.nanoTime();
                for(int i=0;i<(pressure?2:4);i++){
                    check(!stopped.await(10,TimeUnit.SECONDS));
                    check(b.command(probe,()->false).getString("lease").equals(q.getString("lease")));
                }
                check(stopped.await(pressure?13:8,TimeUnit.SECONDS));
                long ms=TimeUnit.NANOSECONDS.toMillis(System.nanoTime()-start);
                check(pressure ? ms>=29000 && ms<33000 : ms>=44000 && ms<48000);
                System.out.println("PASS idle shutdown after "+ms+" ms without renewal by status");
            }else b.release();
            check(!b.occupied() && !b.running() && stopped.getCount()==0);
            check(b.command(q.put("ubuntu","run"),()->false).getString("error").equals("workspace_lost"));
            check(starts.get()==1);
        }finally{Files.delete(dir.resolve(image.sha256));Files.delete(dir);}
    }
    public static void main(String[] args)throws Exception{
        delayedWatch();
        appendAfterApproval(args.length>0 && args[0].equals("--idle"),args.length>1 && args[1].equals("--pressure"));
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
