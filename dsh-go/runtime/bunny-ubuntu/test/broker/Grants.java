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
    public static void main(String[] args)throws Exception{
        delayedWatch();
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
