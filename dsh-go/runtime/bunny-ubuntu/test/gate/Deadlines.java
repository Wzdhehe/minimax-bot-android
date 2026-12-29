// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;
import java.nio.file.Files;
import org.json.*;
import static bunny.ubuntu.Grants.check;

// Slow opt-in wall-clock check. Status reads must not extend either deadline.
public final class Deadlines {
    public static void main(String[] args)throws Exception {
        boolean plan=args[0].equals("approval");
        long deadline=plan?60000:120000;
        try(var b=new TaskBroker(Files.createTempDirectory("ttl"),(files,stop)->{throw new AssertionError();})){
            JSONObject q=new JSONObject().put("session","task").put("ubuntu","open").put("inputs",new JSONArray());
            long before=System.nanoTime();
            q.put("lease",b.command(q,()->false).getString("lease"));
            if(plan){
                q.put("ubuntu","plan").put("approval","perm_12345678").put("digest",Grants.EMPTY)
                 .put("timeoutMs",10000).put("text","{\"name\":\"python\",\"args\":{}}");
                before=System.nanoTime();
                check(b.command(q,()->false).getBoolean("ok"));
            }
            long start=System.nanoTime();
            Thread.sleep(deadline-1500);
            check(b.command(q.put("ubuntu","status"),()->false).getString("lease").equals(q.getString("lease")));
            while(b.occupied() && (System.nanoTime()-start)/1000000<deadline+3000)Thread.sleep(20);
            long ms=(System.nanoTime()-start)/1000000;
            check(!b.occupied() && (System.nanoTime()-before)/1000000>=deadline-1 && ms<deadline+3000);
            System.out.println(args[0]+" expired "+ms+" ms");
        }
    }
}
