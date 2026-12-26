// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import java.io.*;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

public class CacheTest {
    interface Action {void run() throws Exception;}
    static int passes;
    static void check(boolean value){if(!value)throw new AssertionError();passes++;}
    static void reject(Action a)throws Exception{
        try{a.run();throw new AssertionError("accepted");}
        catch(IOException|IllegalArgumentException ok){passes++;}
    }
    static String sha(byte[] b)throws Exception{
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(b));
    }
    public static void main(String[] args)throws Exception{
        Path d=Files.createTempDirectory("ubuntu-install");
        try{
            Path orphan=Files.createDirectory(d.resolve("task-stale"));
            Files.write(orphan.resolve("initrd"),new byte[]{1});
            try(JobDirectory live=JobDirectory.create(d)){
                Files.write(live.initrd(),new byte[]{2});
                JobDirectory.recover(d);
                check(!Files.exists(orphan));
                check(Files.readAllBytes(live.initrd())[0]==2);
            }
            try(var files=Files.list(d)){ check(files.findAny().isEmpty()); }
            Cache c=new Cache(d);
            Path stale=Files.write(d.resolve("unpack-7654321.part"),new byte[]{1});
            Path other=Files.write(d.resolve("unpack-user.part"),new byte[]{2});
            Path link=Files.createSymbolicLink(d.resolve("unpack-1.part"),other);
            Path directory=Files.createDirectory(d.resolve("unpack-2.part"));
            c.recoverUnpacks();
            c.recoverUnpacks();
            check(!Files.exists(stale));
            check(Files.isSymbolicLink(link));
            check(Files.readAllBytes(other)[0]==2);
            check(Files.isDirectory(directory));
            Files.delete(link);Files.delete(directory);Files.delete(other);
            byte[] a="test".getBytes();
            Cache.Spec s=new Cache.Spec("Image",a.length,sha(a));
            Cache.Source source=()->new ByteArrayInputStream(a);
            Cache.Spec disk=new Cache.Spec("root.zst",4,s.sha256);
            reject(()->c.unpack(disk,s,source,source,()->false));
            reject(()->c.unpack(s,disk,source,source,()->false));
            reject(()->c.unpack(s,disk,source,source,()->true));
            reject(()->new Cache.Spec("../../Image",4,s.sha256));
            reject(()->new Guest.Input("../file",4,s.sha256,source));
            reject(()->new Guest.Input("file",-1,s.sha256,source));
            reject(()->c.install(s,()->new ByteArrayInputStream(new byte[3]),()->false));
            reject(()->c.install(s,()->new ByteArrayInputStream(new byte[5]),()->false));
            reject(()->c.install(s,()->new ByteArrayInputStream(new byte[4]),()->false));
            reject(()->c.install(s,source,()->true));
            AtomicInteger count=new AtomicInteger();
            reject(()->c.install(s,source,()->count.incrementAndGet()>1));
            try(var list=Files.list(d)){check(list.count()==0);}
            count.set(0);
            Cache.Source load=()->{count.incrementAndGet();return source.open();};
            ExecutorService pool=Executors.newFixedThreadPool(4);
            try {
                List<Future<Path>> list=new ArrayList<>();
                for(int i=0;i<4;i++)list.add(pool.submit(()->c.install(s,load,()->false)));
                for(Future<Path> path:list)check(path.get().equals(d.resolve(s.sha256)));
                check(count.get()==1);
            } finally {pool.shutdownNow();}
            c.recoverUnpacks();
            Path p=c.verified(s,()->false);
            Files.write(p,new byte[4]);
            reject(()->c.verified(s,()->false));
            check(Arrays.equals(Files.readAllBytes(c.install(s,load,()->false)),a));
            Files.delete(p);
            Files.createSymbolicLink(p,d.resolve("absent"));
            reject(()->c.verified(s,()->false));
            c.install(s,source,()->false);
            check(!Files.isSymbolicLink(p));
            var input=new Guest.Input("doc",4,s.sha256,source);
            Cache.Spec root=new Cache.Spec("root.zst",4,s.sha256);
            reject(()->Boot.compose(d.resolve("out"),c,root,List.of(),List.of(input,input),()->false));
            var large=new Guest.Input("doc",192L<<20,s.sha256,source);
            reject(()->Boot.compose(d.resolve("out"),c,root,List.of(),List.of(large,
                new Guest.Input("extra",4,s.sha256,source)),()->false));
            reject(()->Boot.compose(d.resolve("bad"),c,root,List.of(),List.of(
                new Guest.Input("doc",4,sha(new byte[4]),source)),()->false));
            AtomicInteger starts=new AtomicInteger();
            Guest.Engine fake=new Guest.Engine(){
                public void start(Path image,Path initrd){
                    check(initrd.equals(d.resolve(root.sha256)));
                    starts.incrementAndGet();
                }
                public InputStream output(){
                    return new ByteArrayInputStream("BUNNY1\nACK\n=NDI=\nEND\nACK\n=NDM=\nEND\n".getBytes());
                }
                public OutputStream input(){return OutputStream.nullOutputStream();}
                public void stop(){}
            };
            Path unused=d.resolve("no-overlay");
            try(Guest g=new Guest(fake,unused,c,s,root,List.of(),List.of())){
                check(new String(g.call(a,5000)).equals("42"));
                check(new String(g.call(a,5000)).equals("43"));
                reject(()->g.call(a,5000)); // serial EOF terminates this lease
                check(g.isClosed() && starts.get()==1 && !Files.exists(unused));
            }
            try(Guest g=new Guest(new LinuxEngine(d.resolve("absent")),d,c,s,root,List.of(),List.of())){
                reject(()->g.export("../escape",System.out,100));
                reject(()->g.call(a,0));
                reject(()->g.call(a,300001));
                reject(()->g.call(new byte[262145],1));
                reject(()->g.call(a,1000));
                check(g.isClosed());
            }
            System.out.println("PASS "+passes+" checks");
        } finally {
            try(var files=Files.list(d)){for(Path p:files.toList())Files.delete(p);}
            Files.delete(d);
        }
    }
}
