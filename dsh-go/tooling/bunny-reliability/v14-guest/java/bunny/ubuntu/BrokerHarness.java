// SPDX-License-Identifier: AGPL-3.0-only
// Real TaskBroker + Guest + Cache + JobDirectory + Boot sources, fake Guest.Engine, real host clock.
package bunny.ubuntu;

import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.json.*;

import static bunny.ubuntu.TestSupport.*;

public class BrokerHarness {
    static void expectError(JSONObject r,String code,String what){
        check(!r.optBoolean("ok"),what+": unexpectedly ok "+r);
        checkEq(r.optString("error"),code,what+" error");
    }
    static void expectIOException(Runnable r,String code,String what){
        try{r.run();}catch(RuntimeException e){
            Throwable cause=e.getCause()!=null?e.getCause():e;
            if(cause instanceof IOException && code.equals(cause.getMessage()))return;
            throw new AssertionError(what+": expected IOException "+code+" got "+cause,cause);
        }
        throw new AssertionError(what+": expected IOException "+code);
    }
    static JSONObject emit(JSONObject o){System.out.println(o.toString()); return o;}
    static JSONObject result(String scenario,boolean ok){return obj("scenario",scenario,"ok",ok);}

    static String idleDigest=sha256(new byte[0]);

    static void smoke(Path work)throws Exception{
        try(Fixture f=new Fixture(work)){
            TaskBroker b=f.broker;
            // --- staging + initial inputs + approval review -------------
            byte[] a="hello".getBytes(StandardCharsets.UTF_8);
            byte[] bin=bytes(100,7);
            JSONArray inputs=arrOf(inputs1("a.txt","a.txt",a.length),inputs1("b.bin","b.bin",bin.length));
            String lease=openLease(b,"task-1",inputs);
            check(!lease.isEmpty(),"lease empty");
            checkEq(status(b,"task-1").optString("lease"),lease,"same-task status lease");
            checkEq(status(b,"task-1").optBoolean("occupied"),false,"same-task occupied");
            checkEq(status(b,"task-other").optBoolean("occupied"),true,"other-task occupied");
            expectError(cmd(b,"append","task-1",obj("lease",lease,"offset",1,"data",Base64.getEncoder().encodeToString(a)),()->false),"input_fixed","append offset");
            JSONObject ap=cmd(b,"append","task-1",obj("lease",lease,"offset",0,"data",Base64.getEncoder().encodeToString("he".getBytes(StandardCharsets.UTF_8))),()->false);
            checkEq(ap.getInt("offset"),2,"append1");
            ap=cmd(b,"append","task-1",obj("lease",lease,"offset",2,"data",Base64.getEncoder().encodeToString("llo".getBytes(StandardCharsets.UTF_8))),()->false);
            checkEq(ap.getInt("offset"),5,"append2");
            ap=cmd(b,"append","task-1",obj("lease",lease,"offset",5,"data",Base64.getEncoder().encodeToString(bin)),()->false);
            checkEq(ap.getInt("offset"),105,"append3");
            expectError(cmd(b,"append","task-1",obj("lease",lease,"offset",105,"data",Base64.getEncoder().encodeToString(new byte[]{9})),()->false),"input_limit","append over");
            String digest=sha256(concat(a,bin));
            String text=text("bash",obj("command","cat input/a.txt"));
            JSONObject pr=plan(b,"task-1",lease,digest,"perm_smoke0001","default",text,5000);
            check(pr.optBoolean("ok"),"plan failed "+pr);
            Map<String,String> review=b.review("task-1","perm_smoke0001");
            checkEq(review.get("operation"),"bash","review op");
            checkEq(review.get("policy"),"default","review policy");
            check(review.get("text").contains("a.txt")&&review.get("text").contains("b.bin"),"review inputs names");
            check(review.get("text").replace("\\/","/").contains("cat input/a.txt"),"review full command: "+review.get("text"));
            check(review.get("text").contains(sha256(a))&&review.get("text").contains(sha256(bin)),"review input hashes");
            try{b.approve("task-1","perm_smoke0001","wrong");throw new AssertionError("wrong proof accepted");}
            catch(IOException e){checkEq(e.getMessage(),"approval_changed","wrong proof");}
            b.approve("task-1","perm_smoke0001",review.get("proof"));
            expectError(run(b,"task-1",lease,"perm_smoke0001",text+" ",5000),"approval_changed","run text mismatch");
            expectError(run(b,"task-1",lease,"perm_smoke0001",text,4999),"approval_changed","run timeout mismatch");
            JSONObject rr=run(b,"task-1",lease,"perm_smoke0001",text,5000);
            check(rr.optBoolean("ok"),"run failed "+rr);
            byte[] response=DEFAULT_RESPONSE.getBytes(StandardCharsets.UTF_8);
            checkEq(rr.getInt("bytes"),response.length,"run bytes");
            checkEq(rr.getString("sha256"),sha256(response),"run sha");
            FakeEngine e1=f.lastEngine();
            checkEq(f.engines.size(),1,"one engine");
            checkEq(e1.starts.get(),1,"engine starts");
            check(e1.capturedInitrd!=null && indexOf(e1.capturedInitrd,"work/input/a.txt".getBytes(StandardCharsets.US_ASCII))>=0,"initrd contains input name");
            check(indexOf(e1.capturedInitrd,"hello".getBytes(StandardCharsets.UTF_8))>=0,"initrd contains input bytes");
            byte[] got=readAll(b,"task-1",lease,"perm_smoke0001",response.length);
            checkEq(sha256(got),sha256(response),"read result");
            JSONObject finalTake=take(b,"task-1",lease,"perm_smoke0001",0);
            check(finalTake.optBoolean("ok"),"replay final block");
            checkEq(sha256(parseData(finalTake.getString("data"))),sha256(Arrays.copyOf(response,Math.min(49152,response.length))),"replay data");
            expectError(take(b,"task-1",lease,"perm_smoke0001",1),"no_output","wrong replay offset");
            expectError(run(b,"task-1",lease,"perm_smoke0001",text,5000),"approval_expired","re-run same approval");
            checkEq(b.occupied(),true,"workspace alive after read");
            // --- task grant / automatic matrix ------------------------
            String pyText=text("python",obj("code","print(42)"));
            plan(b,"task-1",lease,digest,"perm_auto0001","auto",pyText,5000);
            checkEq(b.automatic("task-1","perm_auto0001","auto"),false,"automatic without grant");
            expectIOException(()->{try{b.grantTask("task-1","perm_auto0001",b.review("task-1","perm_auto0001").get("proof"),"default");}catch(Exception x){throw new RuntimeException(x);}},"manual_only","grantTask wrong mode");
            b.grantTask("task-1","perm_auto0001",b.review("task-1","perm_auto0001").get("proof"),"auto");
            JSONObject rr2=run(b,"task-1",lease,"perm_auto0001",pyText,5000);
            check(rr2.optBoolean("ok"),"auto python run "+rr2);
            readAll(b,"task-1",lease,"perm_auto0001",rr2.getInt("bytes"));
            plan(b,"task-1",lease,digest,"perm_auto0002","auto",pyText,5000);
            checkEq(b.automatic("task-1","perm_auto0002","auto"),true,"automatic after task grant");
            JSONObject rr3=run(b,"task-1",lease,"perm_auto0002",pyText,5000);
            check(rr3.optBoolean("ok"),"auto reuse run "+rr3);
            readAll(b,"task-1",lease,"perm_auto0002",rr3.getInt("bytes"));
            String bashText=text("bash",obj("command","echo hi"));
            plan(b,"task-1",lease,digest,"perm_bash0001","auto",bashText,5000);
            checkEq(b.automatic("task-1","perm_bash0001","auto"),false,"bash not eligible auto");
            try{b.grantTask("task-1","perm_bash0001",b.review("task-1","perm_bash0001").get("proof"),"auto");throw new AssertionError("bash auto grant accepted");}
            catch(IOException e){checkEq(e.getMessage(),"manual_only","bash grant auto");}
            plan(b,"task-1",lease,digest,"perm_bash0002","bypassPermissions",bashText,5000);
            checkEq(b.automatic("task-1","perm_bash0002","bypassPermissions"),false,"mode switch resets grant");
            b.grantTask("task-1","perm_bash0002",b.review("task-1","perm_bash0002").get("proof"),"bypassPermissions");
            JSONObject rr4=run(b,"task-1",lease,"perm_bash0002",bashText,5000);
            check(rr4.optBoolean("ok"),"bypass bash run "+rr4);
            readAll(b,"task-1",lease,"perm_bash0002",rr4.getInt("bytes"));
            plan(b,"task-1",lease,digest,"perm_bash0003","auto",bashText,5000);
            checkEq(b.automatic("task-1","perm_bash0003","auto"),false,"mode reset on new plan");
            b.approve("task-1","perm_bash0003",b.review("task-1","perm_bash0003").get("proof"));
            JSONObject rr5=run(b,"task-1",lease,"perm_bash0003",bashText,5000);
            check(rr5.optBoolean("ok"),"manual after new plan "+rr5);
            readAll(b,"task-1",lease,"perm_bash0003",rr5.getInt("bytes"));
            // --- export -------------------------------------------------
            String expText=text("export",obj("path","out.txt"));
            JSONObject ep=plan(b,"task-1",lease,digest,"perm_exp00001","default",expText,5000);
            check(ep.optBoolean("ok"),"export plan "+ep);
            b.approve("task-1","perm_exp00001",b.review("task-1","perm_exp00001").get("proof"));
            JSONObject er=run(b,"task-1",lease,"perm_exp00001",expText,5000);
            check(er.optBoolean("ok"),"export run "+er);
            checkEq(er.getInt("bytes"),"EXPORTED-DATA".length(),"export bytes");
            checkEq(new String(readAll(b,"task-1",lease,"perm_exp00001",er.getInt("bytes")),StandardCharsets.UTF_8),"EXPORTED-DATA","export data");
            String missText=text("export",obj("path","missing.txt"));
            plan(b,"task-1",lease,digest,"perm_exp00002","default",missText,5000);
            b.approve("task-1","perm_exp00002",b.review("task-1","perm_exp00002").get("proof"));
            expectError(run(b,"task-1",lease,"perm_exp00002",missText,5000),"artifact_unavailable","missing export");
            checkEq(b.occupied(),true,"workspace alive after missing export");
            checkEq(status(b,"task-1").optString("lease"),lease,"lease after missing export");
            // --- output limit releases --------------------------------
            e1.response=bytes(524289,9);
            String overText=text("bash",obj("command","printf big"));
            plan(b,"task-1",lease,digest,"perm_over0001","default",overText,5000);
            b.approve("task-1","perm_over0001",b.review("task-1","perm_over0001").get("proof"));
            JSONObject over=run(b,"task-1",lease,"perm_over0001",overText,5000);
            expectError(over,"output_limit","output limit");
            checkEq(b.occupied(),false,"output limit retires workspace");
            checkEq(e1.stops.get()>=1,true,"engine stopped after output limit");
            checkEq(f.stagingFiles(),0L,"staging cleaned after output limit");
            // --- release/task end and no boot -------------------------
            String lease2=openLease(b,"task-2",new JSONArray());
            String text2=text("bash",obj("command","echo b"));
            plan(b,"task-2",lease2,idleDigest,"perm_end00001","default",text2,5000);
            String proof2=b.review("task-2","perm_end00001").get("proof");
            check(!proof2.isEmpty(),"proof");
            JSONObject rel=release(b,"task-2",lease2);
            check(rel.optBoolean("ok"),"release "+rel);
            checkEq(b.occupied(),false,"released");
            expectIOException(()->{try{b.review("task-2","perm_end00001");}catch(Exception x){throw new RuntimeException(x);}},"approval_expired","review after release");
            expectError(run(b,"task-2",lease2,"perm_end00001",text2,5000),"workspace_lost","run after release");
            checkEq(f.engines.size(),1,"release did not create engine");
            checkEq(f.stagingFiles(),0L,"staging clean after release");
            // --- pressure blocks open ---------------------------------
            f.pressure.set(true);
            Thread.sleep(5200); // TaskBroker samples pressure every 5s
            expectError(open(b,"task-p","",new JSONArray()),"memory_pressure","open under pressure");
            f.pressure.set(false);
            Thread.sleep(5200); // pressure sample cache is 5s
            String leaseP=openLease(b,"task-p",new JSONArray());
            release(b,"task-p",leaseP);
            // --- validation and cross-task -----------------------------
            String leaseD=openLease(b,"task-d",new JSONArray());
            expectError(plan(b,"task-d",leaseD,idleDigest,"perm_val00001","default",text("bash",obj("command","echo d")),0),"invalid_request","timeout 0");
            expectError(plan(b,"task-d",leaseD,idleDigest,"perm_val00002","default",text("bash",obj("command","echo d")),300001),"invalid_request","timeout too big");
            expectError(plan(b,"task-d",leaseD,idleDigest,"bad","default",text("bash",obj("command","echo d")),1000),"invalid_request","bad approval id");
            expectError(cmd(b,"take","task-x",obj("lease",leaseD,"approval","perm_val00003","offset",0),()->false),"workspace_lost","cross task lease");
            expectError(plan(b,"task-x",leaseD,idleDigest,"perm_val00003","default",text("bash",obj("command","echo d")),1000),"workspace_lost","wrong task");
            expectError(cmd(b,"plan","task-d",obj("lease","bogus","digest",idleDigest,"approval","perm_val00004","mode","default","text",text("bash",obj("command","echo d")),"timeoutMs",1000),()->false),"workspace_lost","wrong lease");
            String dText=text("bash",obj("command","echo d"));
            plan(b,"task-d",leaseD,idleDigest,"perm_val00005","default",dText,5000);
            String dProof=b.review("task-d","perm_val00005").get("proof");
            b.approve("task-d","perm_val00005",dProof);
            expectError(cmd(b,"run","task-d",obj("lease",leaseD,"approval","perm_val00005","text",dText,"timeoutMs",1000),()->false),"approval_changed","run wrong timeout");
            JSONObject dr=run(b,"task-d",leaseD,"perm_val00005",dText,5000);
            check(dr.optBoolean("ok"),"run after wrong attempt "+dr);
            byte[] dbytes=readAll(b,"task-d",leaseD,"perm_val00005",dr.getInt("bytes"));
            checkEq(sha256(dbytes),dr.getString("sha256"),"task-d result");
            release(b,"task-d",leaseD);
            // --- cancel tail ------------------------------------------
            String leaseE=openLease(b,"task-e",new JSONArray());
            String eText=text("bash",obj("command","sleep 30"));
            plan(b,"task-e",leaseE,idleDigest,"perm_cancel01","default",eText,30000);
            b.approve("task-e","perm_cancel01",b.review("task-e","perm_cancel01").get("proof"));
            f.engineConfig=e->e.delayMs=2000;
            AtomicBoolean cancelled=new AtomicBoolean(false);
            ExecutorService pool=Executors.newCachedThreadPool();
            Future<JSONObject> runFuture=pool.submit(()->cmd(b,"run","task-e",obj("lease",leaseE,"approval","perm_cancel01","text",eText,"timeoutMs",30000),cancelled::get));
            int beforeCancel=f.engines.size();
            FakeEngine eCancel=null;
            for(int i=0;i<400&&eCancel==null;i++){
                if(f.engines.size()>beforeCancel)eCancel=f.lastEngine();
                if(eCancel!=null&&eCancel.requestStarted.await(10,TimeUnit.MILLISECONDS))break;
                Thread.sleep(5);
            }
            check(eCancel!=null,"cancel engine");
            Thread.sleep(50);
            long tCancel=System.nanoTime();
            cancelled.set(true);
            JSONObject cr=runFuture.get(5,TimeUnit.SECONDS);
            long cancelTailMs=(System.nanoTime()-tCancel)/1_000_000L;
            expectError(cr,"cancelled","cancel result");
            check(cancelTailMs<1500,"cancel tail too slow: "+cancelTailMs);
            checkEq(b.occupied(),false,"cancel releases");
            // --- timeout ----------------------------------------------
            String leaseF=openLease(b,"task-f",new JSONArray());
            String fText=text("bash",obj("command","sleep 30"));
            plan(b,"task-f",leaseF,idleDigest,"perm_time0001","default",fText,200);
            b.approve("task-f","perm_time0001",b.review("task-f","perm_time0001").get("proof"));
            f.engineConfig=e->e.delayMs=2000;
            long tTimeout=System.nanoTime();
            JSONObject tr=run(b,"task-f",leaseF,"perm_time0001",fText,200);
            long timeoutMs=(System.nanoTime()-tTimeout)/1_000_000L;
            expectError(tr,"timeout","timeout result");
            check(timeoutMs>=150&&timeoutMs<1500,"timeout window "+timeoutMs);
            checkEq(b.occupied(),false,"timeout releases");
            // --- release while running --------------------------------
            String leaseG=openLease(b,"task-g",new JSONArray());
            String gText=text("bash",obj("command","sleep 30"));
            plan(b,"task-g",leaseG,idleDigest,"perm_rel00001","default",gText,30000);
            b.approve("task-g","perm_rel00001",b.review("task-g","perm_rel00001").get("proof"));
            f.engineConfig=e->e.delayMs=2000;
            Future<JSONObject> runG=pool.submit(()->run(b,"task-g",leaseG,"perm_rel00001",gText,30000));
            for(int i=0;i<200&&f.engines.size()<5;i++)Thread.sleep(5);
            Thread.sleep(100);
            long tRel=System.nanoTime();
            JSONObject relG=release(b,"task-g",leaseG);
            check(relG.optBoolean("ok"),"release while running "+relG);
            JSONObject gr=runG.get(5,TimeUnit.SECONDS);
            long relTailMs=(System.nanoTime()-tRel)/1_000_000L;
            expectError(gr,"cancelled","release while running result");
            check(relTailMs<1500,"release tail "+relTailMs);
            checkEq(b.occupied(),false,"release while running clears");
            // --- busy while running / status non-renew ----------------
            String leaseH=openLease(b,"task-h",new JSONArray());
            String hText=text("bash",obj("command","sleep 0.5"));
            plan(b,"task-h",leaseH,idleDigest,"perm_busy0001","default",hText,5000);
            b.approve("task-h","perm_busy0001",b.review("task-h","perm_busy0001").get("proof"));
            f.engineConfig=e->e.delayMs=500;
            Future<JSONObject> runH=pool.submit(()->run(b,"task-h",leaseH,"perm_busy0001",hText,5000));
            for(int i=0;i<200&&f.engines.size()<6;i++)Thread.sleep(5);
            Thread.sleep(80);
            expectError(plan(b,"task-h",leaseH,idleDigest,"perm_busy0002","default",hText,5000),"busy","plan while running");
            JSONObject st=status(b,"task-h");
            checkEq(st.optString("lease"),leaseH,"status while running");
            JSONObject hr=runH.get(5,TimeUnit.SECONDS);
            check(hr.optBoolean("ok"),"busy run completes "+hr);
            readAll(b,"task-h",leaseH,"perm_busy0001",hr.getInt("bytes"));
            release(b,"task-h",leaseH);
            // --- approval continuity / duplicate / revoke --------------
            String leaseI=openLease(b,"task-i",new JSONArray());
            String iText=text("python",obj("code","print(1)"));
            plan(b,"task-i",leaseI,idleDigest,"perm_dup00001","default",iText,5000);
            String iProof=b.review("task-i","perm_dup00001").get("proof");
            expectError(plan(b,"task-i",leaseI,idleDigest,"perm_dup00001","default",iText,5000),"duplicate_plan","duplicate plan id");
            plan(b,"task-i",leaseI,idleDigest,"perm_dup00002","default",iText,5000);
            try{b.approve("task-i","perm_dup00002",iProof);throw new AssertionError("old proof accepted");}
            catch(IOException e){checkEq(e.getMessage(),"approval_changed","old proof after replan");}
            String proof2b=b.review("task-i","perm_dup00002").get("proof");
            b.approve("task-i","perm_dup00002",proof2b);
            b.revoke("task-i","perm_dup00002");
            expectError(run(b,"task-i",leaseI,"perm_dup00002",iText,5000),"approval_changed","run after revoke");
            b.approve("task-i","perm_dup00002",proof2b);
            JSONObject ir=run(b,"task-i",leaseI,"perm_dup00002",iText,5000);
            check(ir.optBoolean("ok"),"run after revoke reapprove "+ir);
            readAll(b,"task-i",leaseI,"perm_dup00002",ir.getInt("bytes"));
            release(b,"task-i",leaseI);
            pool.shutdownNow();
            JSONObject out=result("smoke",true);
            out.put("engines",f.engines.size());
            out.put("factoryCalls",f.factoryCalls.get());
            out.put("cancelTailMs",cancelTailMs);
            out.put("timeoutMs",timeoutMs);
            out.put("relTailMs",relTailMs);
            emit(out);
        }
    }
    static byte[] concat(byte[]... arrays){
        int n=0; for(byte[] x:arrays)n+=x.length;
        byte[] out=new byte[n]; int p=0;
        for(byte[] x:arrays){System.arraycopy(x,0,out,p,x.length);p+=x.length;}
        return out;
    }
    static int indexOf(byte[] hay,byte[] needle){
        if(hay==null||needle.length==0)return -1;
        outer: for(int i=0;i+needle.length<=hay.length;i++){
            for(int j=0;j<needle.length;j++)if(hay[i+j]!=needle[j])continue outer;
            return i;
        }
        return -1;
    }
    static String lastDigest(Fixture f,String task){return idleDigest;}

    static boolean scenarioFailed=false;
    static boolean extendScenario(Path work)throws Exception{
        try(Fixture f=new Fixture(work)){
            TaskBroker b=f.broker;
            byte[] a="hello".getBytes(StandardCharsets.UTF_8);
            String lease=openLease(b,"ext-task",arrOf(inputs1("a.txt","a.txt",a.length)));
            cmd(b,"append","ext-task",obj("lease",lease,"offset",0,"data",Base64.getEncoder().encodeToString(a)),()->false);
            String aDigest=sha256(a);
            String baseText=text("bash",obj("command","cat input/a.txt"));
            plan(b,"ext-task",lease,aDigest,"perm_extbase1","default",baseText,5000);
            b.approve("ext-task","perm_extbase1",b.review("ext-task","perm_extbase1").get("proof"));
            JSONObject baseRun=run(b,"ext-task",lease,"perm_extbase1",baseText,5000);
            check(baseRun.optBoolean("ok"),"base run "+baseRun);
            readAll(b,"ext-task",lease,"perm_extbase1",baseRun.getInt("bytes"));
            JSONObject ext=cmd(b,"extend","ext-task",obj("lease",lease,"inputs",arrOf(inputs1("c.txt","c.txt",4))),()->false);
            check(ext.optBoolean("ok"),"extend "+ext);
            byte[] cBytes="data".getBytes(StandardCharsets.UTF_8);
            JSONObject exAppend=cmd(b,"append","ext-task",obj("lease",lease,"offset",0,"data",Base64.getEncoder().encodeToString(cBytes)),()->false);
            checkEq(exAppend.getInt("offset"),4,"extend append");
            String extText=text("bash",obj("command","cat input/c.txt"));
            // Contract as used by bunny-ubuntu-inputs.mjs upload(): digest covers only the extended batch.
            JSONObject newDigestPlan=plan(b,"ext-task",lease,sha256(cBytes),"perm_extnew01","default",extText,5000);
            boolean newDigestOk=newDigestPlan.optBoolean("ok");
            String newDigestError=newDigestPlan.optString("error","");
            boolean serialImportOk=false;
            if(newDigestOk){
                String reviewText=b.review("ext-task","perm_extnew01").get("text");
                check(reviewText.contains("a.txt")&&reviewText.contains("c.txt"),"extend review inputs");
                b.approve("ext-task","perm_extnew01",b.review("ext-task","perm_extnew01").get("proof"));
                JSONObject rr=run(b,"ext-task",lease,"perm_extnew01",extText,5000);
                check(rr.optBoolean("ok"),"extend run "+rr);
                readAll(b,"ext-task",lease,"perm_extnew01",rr.getInt("bytes"));
                FakeEngine e=f.lastEngine();
                serialImportOk=e!=null&&e.imports.get()==1&&"c.txt".equals(e.importedNames.get(0))&&
                    new String(e.lastImport,StandardCharsets.UTF_8).equals("data");
            }
            boolean ok=newDigestOk&&serialImportOk;
            JSONObject out=result("extend",ok);
            out.put("newDigestOk",newDigestOk);
            out.put("newDigestError",newDigestError);
            out.put("serialImportOk",serialImportOk);
            emit(out);
            if(!ok)scenarioFailed=true;
            return ok;
        }
    }

    // ---- real-clock boundary scenarios --------------------------------
    static void approvalBoundary(Path work)throws Exception{
        try(Fixture f=new Fixture(work)){
            TaskBroker b=f.broker;
            long t0=System.nanoTime();
            String lease=openLease(b,"approval",new JSONArray());
            String txt=text("bash",obj("command","echo wait"));
            plan(b,"approval",lease,idleDigest,"perm_wait0001","default",txt,5000);
            String proof=b.review("approval","perm_wait0001").get("proof");
            b.approve("approval","perm_wait0001",proof);
            f.pressure.set(true); // approval must survive pressure until 60s
            sleepUntil(t0,31_000);
            Map<String,String> at31=b.review("approval","perm_wait0001");
            check(at31.get("operation").equals("bash"),"review at 31s under pressure");
            checkEq(status(b,"approval").optString("lease"),lease,"occupied 31s");
            sleepUntil(t0,59_200);
            checkEq(b.review("approval","perm_wait0001").get("operation"),"bash","review just before 60s");
            checkEq(b.occupied(),true,"occupied 59.2s");
            sleepUntil(t0,60_400);
            try{b.review("approval","perm_wait0001");throw new AssertionError("review at 60.4s succeeded");}
            catch(IOException e){checkEq(e.getMessage(),"approval_expired","review after 60s");}
            expectError(run(b,"approval",lease,"perm_wait0001",txt,5000),"workspace_lost","run after 60s");
            checkEq(b.occupied(),false,"expired at 60s");
            checkEq(f.engines.size(),0,"approval expiry never boots");
            checkEq(f.stagingFiles(),0L,"staging clean at expiry");
            JSONObject out=result("approval-boundary",true);
            out.put("wallMs",(System.nanoTime()-t0)/1_000_000L);
            out.put("engines",f.engines.size());
            emit(out);
        }
    }

    static void idleBoundary(Path work)throws Exception{
        try(Fixture f=new Fixture(work)){
            TaskBroker b=f.broker;
            String lease=openLease(b,"idle",new JSONArray());
            String txt=text("bash",obj("command","echo idle"));
            plan(b,"idle",lease,idleDigest,"perm_idle0001","default",txt,5000);
            b.approve("idle","perm_idle0001",b.review("idle","perm_idle0001").get("proof"));
            JSONObject rr=run(b,"idle",lease,"perm_idle0001",txt,5000);
            check(rr.optBoolean("ok"),"run "+rr);
            int bytes=rr.getInt("bytes");
            readAll(b,"idle",lease,"perm_idle0001",bytes);
            long t0=System.nanoTime();
            // final block replay window is 15s
            sleepUntil(t0,14_400);
            byte[] replay=readAll(b,"idle",lease,"perm_idle0001",bytes);
            checkEq(sha256(replay),rr.getString("sha256"),"replay before 15s");
            sleepUntil(t0,15_400);
            expectError(take(b,"idle",lease,"perm_idle0001",0),"no_output","replay after 15s");
            checkEq(status(b,"idle").optString("lease"),lease,"occupied at 15.4s");
            sleepUntil(t0,25_000);
            checkEq(status(b,"idle").optString("lease"),lease,"status at 25s does not retire or renew");
            sleepUntil(t0,44_400);
            checkEq(status(b,"idle").optString("lease"),lease,"occupied at 44.4s");
            sleepUntil(t0,45_400);
            JSONObject st=status(b,"idle");
            checkEq(st.optString("lease"),"","expired at 45.4s");
            checkEq(st.optBoolean("occupied"),false,"idle expired occupied");
            checkEq(f.engines.get(0).stops.get()>=1,true,"engine stopped on idle");
            checkEq(f.stagingFiles(),0L,"staging clean on idle");
            JSONObject out=result("idle-boundary",true);
            out.put("wallMs",(System.nanoTime()-t0)/1_000_000L);
            emit(out);
        }
    }
    static void pressureBoundary(Path work)throws Exception{
        try(Fixture f=new Fixture(work)){
            TaskBroker b=f.broker;
            String lease=openLease(b,"pressure",new JSONArray());
            String txt=text("bash",obj("command","echo pressure"));
            plan(b,"pressure",lease,idleDigest,"perm_pres0001","default",txt,5000);
            b.approve("pressure","perm_pres0001",b.review("pressure","perm_pres0001").get("proof"));
            JSONObject rr=run(b,"pressure",lease,"perm_pres0001",txt,5000);
            check(rr.optBoolean("ok"),"run "+rr);
            readAll(b,"pressure",lease,"perm_pres0001",rr.getInt("bytes"));
            long t0=System.nanoTime();
            f.pressure.set(true);
            sleepUntil(t0,29_400);
            checkEq(status(b,"pressure").optString("lease"),lease,"occupied at 29.4s under pressure");
            sleepUntil(t0,30_400);
            JSONObject st=status(b,"pressure");
            checkEq(st.optString("lease"),"","pressure expired at 30.4s");
            checkEq(st.optBoolean("occupied"),false,"pressure expired occupied");
            checkEq(f.engines.get(0).stops.get()>=1,true,"engine stopped under pressure");
            JSONObject out=result("pressure-boundary",true);
            out.put("wallMs",(System.nanoTime()-t0)/1_000_000L);
            emit(out);
        }
    }
    static void transferBoundary(Path work)throws Exception{
        try(Fixture f1=new Fixture(work.resolve("unread"));Fixture f2=new Fixture(work.resolve("upload"))){
            ExecutorService pool=Executors.newFixedThreadPool(2);
            AtomicReference<Throwable> failure=new AtomicReference<>();
            long[] walls=new long[2];
            Future<?> a=pool.submit(()->{
                try{
                    long t0=System.nanoTime(); walls[0]=t0;
                    TaskBroker b=f1.broker;
                    String lease=openLease(b,"transfer-a",new JSONArray());
                    String txt=text("bash",obj("command","echo unread"));
                    plan(b,"transfer-a",lease,idleDigest,"perm_tran0001","default",txt,5000);
                    b.approve("transfer-a","perm_tran0001",b.review("transfer-a","perm_tran0001").get("proof"));
                    JSONObject rr=run(b,"transfer-a",lease,"perm_tran0001",txt,5000);
                    check(rr.optBoolean("ok"),"run "+rr);
                    // do not read result: transfer deadline 120s, not 45s
                    sleepUntil(t0,45_400);
                    checkEq(status(b,"transfer-a").optString("lease"),lease,"unread occupied 45.4s");
                    sleepUntil(t0,119_400);
                    checkEq(status(b,"transfer-a").optString("lease"),lease,"unread occupied 119.4s");
                    sleepUntil(t0,120_400);
                    checkEq(status(b,"transfer-a").optString("lease"),"","unread expired 120.4s");
                    checkEq(f1.engines.get(0).stops.get()>=1,true,"unread engine stopped");
                }catch(Throwable t){failure.compareAndSet(null,t);}
            });
            Future<?> c=pool.submit(()->{
                try{
                    long t0=System.nanoTime(); walls[1]=t0;
                    TaskBroker b=f2.broker;
                    String lease=openLease(b,"transfer-b",arrOf(inputs1("stall.bin","stall.bin",100)));
                    cmd(b,"append","transfer-b",obj("lease",lease,"offset",0,"data",Base64.getEncoder().encodeToString(bytes(10,3))),()->false);
                    // stalled upload: transfer deadline 120s, not idle 45s
                    sleepUntil(t0,45_400);
                    checkEq(status(b,"transfer-b").optString("lease"),lease,"upload occupied 45.4s");
                    sleepUntil(t0,119_400);
                    checkEq(status(b,"transfer-b").optString("lease"),lease,"upload occupied 119.4s");
                    sleepUntil(t0,120_400);
                    checkEq(status(b,"transfer-b").optString("lease"),"","upload expired 120.4s");
                    checkEq(f2.stagingFiles(),0L,"upload staging cleaned");
                }catch(Throwable t){failure.compareAndSet(null,t);}
            });
            a.get(); c.get();
            pool.shutdownNow();
            if(failure.get()!=null)throw new RuntimeException(failure.get());
            JSONObject out=result("transfer-boundary",true);
            out.put("wallMs",Math.max((System.nanoTime()-walls[0])/1_000_000L,(System.nanoTime()-walls[1])/1_000_000L));
            emit(out);
        }
    }
    static Object field(Object o,String name)throws Exception{
        java.lang.reflect.Field f=o.getClass().getDeclaredField(name);f.setAccessible(true);return f.get(o);
    }
    static void setField(Object o,String name,Object v)throws Exception{
        java.lang.reflect.Field f=o.getClass().getDeclaredField(name);f.setAccessible(true);f.set(o,v);
    }
    static boolean staleAndLate(Path work)throws Exception{
        try(Fixture f=new Fixture(work)){
            TaskBroker b=f.broker;
            long t0=System.nanoTime();
            String leaseA=openLease(b,"stale-a",new JSONArray());
            String txtA=text("bash",obj("command","echo stale"));
            plan(b,"stale-a",leaseA,idleDigest,"perm_stale001","default",txtA,5000);
            String proofA=b.review("stale-a","perm_stale001").get("proof");
            b.approve("stale-a","perm_stale001",proofA);
            ScheduledFuture<?> oldExpiry=(ScheduledFuture<?>)field(b,"expiry");
            check(oldExpiry!=null,"A expiry armed");
            // Test-only: keep the captured timer callback alive past release so it can be invoked on the replacement task.
            setField(b,"expiry",null);
            release(b,"stale-a",leaseA);
            String leaseB=openLease(b,"stale-b",new JSONArray());
            String txtB=text("bash",obj("command","echo new"));
            plan(b,"stale-b",leaseB,idleDigest,"perm_stale002","default",txtB,5000);
            b.approve("stale-b","perm_stale002",b.review("stale-b","perm_stale002").get("proof"));
            JSONObject br=run(b,"stale-b",leaseB,"perm_stale002",txtB,5000);
            check(br.optBoolean("ok"),"B run "+br);
            readAll(b,"stale-b",leaseB,"perm_stale002",br.getInt("bytes"));
            // Late approval from A must not execute against B or resurrect A.
            expectError(run(b,"stale-a",leaseA,"perm_stale001",txtA,5000),"workspace_lost","late approval run old task");
            expectError(run(b,"stale-b",leaseB,"perm_stale001",txtA,5000),"approval_expired","old approval id on new task");
            try{b.review("stale-a","perm_stale001");throw new AssertionError("late review accepted");}
            catch(IOException e){checkEq(e.getMessage(),"approval_expired","late review");}
            try{b.approve("stale-b","perm_stale001",proofA);throw new AssertionError("late approve accepted");}
            catch(IOException e){checkEq(e.getMessage(),"approval_expired","late approve");}
            long usedAt=System.nanoTime();
            // Test-only: cancel B's own timer so only the stale A callback can retire it during the wait.
            ScheduledFuture<?> bExpiry=(ScheduledFuture<?>)field(b,"expiry");
            if(bExpiry!=null)bExpiry.cancel(false);
            setField(b,"expiry",null);
            sleepUntil(usedAt,45_300);
            ((Runnable)oldExpiry).run(); // Would retire idle B if the generation/active guard were missing.
            checkEq(b.occupied(),true,"stale A callback retired replacement task");
            release(b,"stale-b",leaseB);
            checkEq(f.engines.size(),1,"only B booted");
            JSONObject out=result("stale-and-late",true);
            out.put("wallMs",(System.nanoTime()-t0)/1_000_000L);
            out.put("forcedStaleCallback",true);
            emit(out);
            return true;
        }
    }
    static boolean concurrencyScenario(Path work)throws Exception{
        try(Fixture f=new Fixture(work)){
            TaskBroker b=f.broker;
            int threads=16;
            ExecutorService pool=Executors.newFixedThreadPool(threads);
            CountDownLatch ready=new CountDownLatch(threads), go=new CountDownLatch(1);
            List<Future<JSONObject>> opens=new ArrayList<>();
            for(int i=0;i<threads;i++){
                final int n=i;
                opens.add(pool.submit(()->{
                    ready.countDown(); go.await();
                    return open(b,"conc-"+n,"",new JSONArray());
                }));
            }
            ready.await(); go.countDown();
            int ok=0,busy=0; String winnerTask="",winnerLease="";
            for(int i=0;i<threads;i++){
                JSONObject r=opens.get(i).get();
                if(r.optBoolean("ok")){ok++;winnerTask="conc-"+i;winnerLease=r.getString("lease");}
                else if("busy".equals(r.optString("error")))busy++;
            }
            checkEq(ok,1,"exactly one concurrent open");
            checkEq(busy,threads-1,"other opens busy");
            // Concurrent status reads while active: no stale lease or exception.
            List<Future<JSONObject>> statuses=new ArrayList<>();
            CountDownLatch sgo=new CountDownLatch(1);
            for(int i=0;i<8;i++){
                final int n=i;
                statuses.add(pool.submit(()->{sgo.await();return status(b,"conc-"+n);}));
            }
            sgo.countDown();
            for(int i=0;i<8;i++){
                JSONObject st=statuses.get(i).get();
                check(st.optBoolean("ok"),"status ok");
                if(i==Integer.parseInt(winnerTask.substring(5)))
                    checkEq(st.optString("lease"),winnerLease,"winner status lease");
                else{
                    checkEq(st.optString("lease"),"","other status no lease");
                    checkEq(st.optBoolean("occupied"),true,"other status occupied");
                }
            }
            release(b,winnerTask,winnerLease);
            // Concurrent append at the same offset: exactly one wins, other is input_fixed, bytes not duplicated.
            JSONArray rows=arrOf(inputs1("race.bin","race.bin",8));
            String lease=openLease(b,"conc-file",rows);
            CountDownLatch ago=new CountDownLatch(1);
            Future<JSONObject> a=pool.submit(()->{ago.await();return cmd(b,"append","conc-file",obj("lease",lease,"offset",0,"data",Base64.getEncoder().encodeToString("AAAA".getBytes(StandardCharsets.UTF_8))),()->false);});
            Future<JSONObject> c=pool.submit(()->{ago.await();return cmd(b,"append","conc-file",obj("lease",lease,"offset",0,"data",Base64.getEncoder().encodeToString("BBBB".getBytes(StandardCharsets.UTF_8))),()->false);});
            ago.countDown();
            JSONObject ra=a.get(), rc=c.get();
            int appendsOk=(ra.optBoolean("ok")?1:0)+(rc.optBoolean("ok")?1:0);
            checkEq(appendsOk,1,"one winning append");
            check(ra.optBoolean("ok")?rc.optString("error").equals("input_fixed"):ra.optString("error").equals("input_fixed"),"loser input_fixed");
            JSONObject win=ra.optBoolean("ok")?ra:rc;
            checkEq(win.getInt("offset"),4,"winning offset");
            JSONObject rest=cmd(b,"append","conc-file",obj("lease",lease,"offset",4,"data",Base64.getEncoder().encodeToString("CCCC".getBytes(StandardCharsets.UTF_8))),()->false);
            checkEq(rest.getInt("offset"),8,"rest append");
            release(b,"conc-file",lease);
            pool.shutdownNow();
            JSONObject out=result("concurrency",true);
            out.put("opensOk",ok);out.put("opensBusy",busy);out.put("appendsOk",appendsOk);
            emit(out);
            return true;
        }
    }
    static long procCpuMs()throws IOException{
        String stat=new String(Files.readAllBytes(Paths.get("/proc/self/stat")),StandardCharsets.US_ASCII);
        int rp=stat.lastIndexOf(')');
        String[] f=stat.substring(rp+2).split(" ");
        long ticks=Long.parseLong(f[11])+Long.parseLong(f[12]);
        return ticks*10;
    }
    static long procKb(String key)throws IOException{
        for(String l:Files.readAllLines(Paths.get("/proc/self/status")))
            if(l.startsWith(key+":"))return Long.parseLong(l.replaceAll("[^0-9]",""));
        return -1;
    }
    static boolean perfScenario(Path work)throws Exception{
        long cpu0=procCpuMs();
        try(Fixture f=new Fixture(work)){
            TaskBroker b=f.broker;
            String txt=text("bash",obj("command","echo perf"));
            long[] cold=new long[5], warm=new long[5], tail=new long[5];
            int responseBytes=0;
            for(int i=0;i<6;i++){
                long t0=System.nanoTime();
                String task="perf-"+i;
                String lease=openLease(b,task,new JSONArray());
                String id=String.format("perm_perf%04d",i);
                plan(b,task,lease,idleDigest,id,"default",txt,5000);
                b.approve(task,id,b.review(task,id).get("proof"));
                JSONObject rr=run(b,task,lease,id,txt,5000);
                check(rr.optBoolean("ok"),"cold run "+rr);
                byte[] got=readAll(b,task,lease,id,rr.getInt("bytes"));
                checkEq(sha256(got),rr.getString("sha256"),"cold read");
                responseBytes=rr.getInt("bytes");
                long coldMs=(System.nanoTime()-t0)/1_000_000L;
                long w0=System.nanoTime();
                String id2=String.format("perm_warm%04d",i);
                plan(b,task,lease,idleDigest,id2,"default",txt,5000);
                b.approve(task,id2,b.review(task,id2).get("proof"));
                JSONObject rr2=run(b,task,lease,id2,txt,5000);
                check(rr2.optBoolean("ok"),"warm run "+rr2);
                readAll(b,task,lease,id2,rr2.getInt("bytes"));
                long warmMs=(System.nanoTime()-w0)/1_000_000L;
                release(b,task,lease);
                if(i>0){cold[i-1]=coldMs;warm[i-1]=warmMs;}
            }
            ExecutorService pool=Executors.newCachedThreadPool();
            for(int i=0;i<6;i++){
                String task="cancel-"+i;
                String ct=text("bash",obj("command","sleep 30"));
                String cid=String.format("perm_cncl%04d",i);
                String lease=openLease(b,task,new JSONArray());
                plan(b,task,lease,idleDigest,cid,"default",ct,30000);
                b.approve(task,cid,b.review(task,cid).get("proof"));
                f.engineConfig=e->e.delayMs=500;
                int before=f.engines.size();
                AtomicBoolean cancelled=new AtomicBoolean(false);
                Future<JSONObject> fut=pool.submit(()->cmd(b,"run",task,obj("lease",lease,"approval",cid,"text",ct,"timeoutMs",30000),cancelled::get));
                FakeEngine fe=null;
                for(int n=0;n<1000&&fe==null;n++){
                    if(f.engines.size()>before)fe=f.lastEngine();
                    if(fe!=null&&fe.requestStarted.await(10,TimeUnit.MILLISECONDS))break;
                    Thread.sleep(1);
                }
                check(fe!=null,"cancel engine created");
                Thread.sleep(20);
                long c0=System.nanoTime();
                cancelled.set(true);
                JSONObject cr=fut.get(5,TimeUnit.SECONDS);
                long tailMs=(System.nanoTime()-c0)/1_000_000L;
                expectError(cr,"cancelled","cancel tail");
                checkEq(b.occupied(),false,"cancel released");
                if(i>0)tail[i-1]=tailMs;
            }
            pool.shutdownNow();
            JSONObject out=result("perf",true);
            JSONArray ca=new JSONArray(),wa=new JSONArray(),ta=new JSONArray();
            for(int i=0;i<5;i++){ca.put(cold[i]);wa.put(warm[i]);ta.put(tail[i]);}
            out.put("coldMs",ca);out.put("warmMs",wa);out.put("cancelTailMs",ta);out.put("responseBytes",responseBytes);
            out.put("processCpuMs",procCpuMs()-cpu0);
            out.put("rssKb",procKb("VmRSS"));out.put("rssPeakKb",procKb("VmHWM"));
            emit(out);
            return true;
        }
    }
    static void sleepUntil(long startNanos,long targetMs)throws InterruptedException{
        long end=startNanos+targetMs*1_000_000L;
        while(true){
            long left=end-System.nanoTime();
            if(left<=0)break;
            Thread.sleep(Math.min(1000,Math.max(1,left/1_000_000L)));
        }
    }

    public static void main(String[] args)throws Exception{
        String scenario=args[0];
        Path work=Paths.get(args[1]);
        if(Files.exists(work)){
            try(var walk=Files.walk(work)){
                walk.sorted(Comparator.reverseOrder()).forEach(p->{try{Files.deleteIfExists(p);}catch(IOException ignored){}});
            }
        }
        Files.createDirectories(work);
        try{
            switch(scenario){
                case "smoke": smoke(work); break;
                case "approval-boundary": approvalBoundary(work); break;
                case "idle-boundary": idleBoundary(work); break;
                case "pressure-boundary": pressureBoundary(work); break;
                case "transfer-boundary": transferBoundary(work); break;
                case "extend": extendScenario(work); break;
                case "stale-and-late": staleAndLate(work); break;
                case "concurrency": concurrencyScenario(work); break;
                case "perf": perfScenario(work); break;
                default: throw new IllegalArgumentException("unknown scenario "+scenario);
            }
        }catch(Throwable t){
            JSONObject out=result(scenario,false);
            out.put("error",String.valueOf(t));
            out.put("stack",stack(t));
            try{emit(out);}catch(Exception ignored){}
            t.printStackTrace(System.err);
            System.exit(1);
        }
        if(scenarioFailed)System.exit(1);
        System.exit(0);
    }
    static String stack(Throwable t){
        StringWriter w=new StringWriter(); t.printStackTrace(new PrintWriter(w));
        String s=w.toString(); return s.length()>4000?s.substring(0,4000):s;
    }
}
