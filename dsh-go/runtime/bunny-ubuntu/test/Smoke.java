// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;
import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;

public class Smoke {
    static Path dir, jobs, exe;
    static Cache cache;
    static Cache.Spec kernel,root;
    static List<Cache.Spec> wheels=new ArrayList<>();
    static List<Guest.Input> inputs=new ArrayList<>();
    static String hash(Path p)throws Exception{
        MessageDigest h=MessageDigest.getInstance("SHA-256");
        try(InputStream in=Files.newInputStream(p)){
            byte[] b=new byte[65536]; int n;
            while((n=in.read(b))>=0)h.update(b,0,n);
        }
        return HexFormat.of().formatHex(h.digest());
    }
    static Cache.Spec install(Path p)throws Exception{
        Cache.Spec s=new Cache.Spec(p.getFileName().toString(),Files.size(p),hash(p));
        cache.install(s,()->Files.newInputStream(p),()->false);
        cache.install(s,()->{throw new AssertionError("cache miss");},()->false);
        return s;
    }
    static void ok(boolean b){if(!b)throw new AssertionError();}
    static String call(Guest g,String json,String needle)throws Exception{
        long start=System.nanoTime();
        String s=new String(g.call(json.getBytes(StandardCharsets.UTF_8),300000),StandardCharsets.UTF_8);
        System.out.printf("%.1fs %s%n",(System.nanoTime()-start)/1e9,s.substring(0,Math.min(450,s.length())));
        if(!s.contains(needle))throw new AssertionError(s.substring(Math.max(0,s.length()-800)));
        return s;
    }
    static String python(String s){return "{\"name\":\"python\",\"args\":{\"code\":\""+
            s.replace("\\","\\\\").replace("\"","\\\"").replace("\n","\\n")+"\"}}";}
    static Guest guest(){return new Guest(new LinuxEngine(exe),jobs,cache,kernel,root,wheels,inputs);}
    public static void main(String[] a)throws Exception{
        dir=Paths.get(a[0]); jobs=dir.resolve("jobs");exe=Paths.get(a[1]);
        cache=new Cache(dir.resolve("cache"));
        Path image=dir.resolve("boot/Image"),ram=dir.resolve("boot/root.zst");
        kernel=new Cache.Spec("Image",Files.size(image),hash(image));
        root=new Cache.Spec("root.zst",Files.size(ram),hash(ram));
        Path assets=dir.resolve("boot/assets/ubuntu");
        cache=new Cache(Files.createTempDirectory(dir,"apk-cache-"));
        cache.unpack(kernel,root,()->Files.newInputStream(assets.resolve("kernel.dat")),
            ()->Files.newInputStream(assets.resolve("root.dat")),()->false);
        Cache.Source miss=()->{throw new AssertionError("unexpected re-extraction");};
        cache.unpack(kernel,root,miss,miss,()->false);
        System.out.println("PASS offline APK assets and verified cache hit");
        for(String n:new String[]{"big.zip","bad.zip"}){
            Path file=dir.resolve(n);
            inputs.add(new Guest.Input(n,Files.size(file),hash(file),()->Files.newInputStream(file)));
        }
        try(Guest g=guest()){
            call(g,"{\"name\":\"bash\",\"args\":{\"command\":\"df -h / /tmp; uname -m; id; python3 -V; ls input;cat /etc/os-release\"}}","uid=1000");
            call(g,python("import os;assert not os.access('/work/input/big.zip',os.W_OK);assert 'HOST_SENTINEL' not in os.environ;assert not os.path.exists('/data/data');assert [r.split(':')[0].strip() for r in open('/proc/net/dev').readlines()[2:]]==['lo'];print('OK')"),"OK");
            call(g,"{\"name\":\"unzip\",\"args\":{\"path\":\"input/bad.zip\",\"destination\":\"bad\"}}","zip_entry");
            call(g,"{\"name\":\"unzip\",\"args\":{\"path\":\"input/big.zip\",\"destination\":\"test\"}}","67108869");
            call(g,"{\"name\":\"unzip\",\"args\":{\"path\":\"input/big.zip\",\"destination\":\"subset\",\"members\":[\"subset/test.txt\"]}}","\"bytes\": 5");
            call(g,python("from pathlib import Path; assert not Path('subset/data.bin').exists();print(Path('subset/subset/test.txt').read_text())"),"small");
            call(g,"{\"name\":\"write\",\"args\":{\"path\":\"a.txt\",\"content\":\""+ "a".repeat(2304)+"Price\"}}","2309");
            call(g,"{\"name\":\"edit\",\"args\":{\"file_path\":\"/work/a.txt\",\"old_string\":\"Price\",\"new_string\":\"price\"}}","true");
            call(g,"{\"name\":\"read\",\"args\":{\"path\":\"a.txt\"}}","price");
            call(g,"{\"name\":\"edit\",\"args\":{\"file_path\":\"a.txt\",\"old_string\":\"a\",\"new_string\":\"b\"}}","match_count");
            call(g,"{\"name\":\"read\",\"args\":{\"path\":\"/etc/passwd\"}}","outside_workspace");
            call(g,python("import os;os.symlink('/etc/passwd','linked.txt')"),"\"exit_code\": 0");
            call(g,"{\"name\":\"write\",\"args\":{\"path\":\"linked.txt\",\"content\":\"x\"}}","outside_workspace");
            call(g,python("import os;os.symlink('a.txt','alias.txt')"),"\"exit_code\": 0");
            try {g.export("alias.txt",new ByteArrayOutputStream(),60000);throw new AssertionError();}
            catch(Guest.ArtifactFailure e){ok(!g.isClosed());}
            call(g,python("print('q'*70000)"),"\"truncated\": true");
            call(g,python("import csv,io;print(sum(int(x['value']) for x in csv.DictReader(io.StringIO('value\\n7\\n35\\n'))))"),"42");
            call(g,python("print(1/0)"),"ZeroDivisionError");
            call(g,python("print(84//2)"),"42");
            call(g,"{\"name\":\"glob\",\"args\":{\"pattern\":\"*.txt\"}}","a.txt");
            call(g,"{\"name\":\"grep\",\"args\":{\"pattern\":\"price\"}}","a.txt");
            call(g,python("import pypdf,xlrd,xlsxwriter;print('AUTO_OFFLINE_OK')"),"AUTO_OFFLINE_OK");
            call(g,"{\"name\":\"pip_install\",\"args\":{\"packages\":[\"xlrd==2.0.2\",\"pypdf==6.4.2\",\"xlsxwriter==3.2.9\"]}}","Successfully installed");
            call(g,python("import xlrd;print(xlrd.__version__)"),"2.0.2");
            call(g,python(Files.readString(Paths.get("test/office.py"))),"AUTO_CSV_OK");
            call(g,"{\"name\":\"pip_install\",\"args\":{\"packages\":[\"openpyxl==3.1.5\",\"reportlab==4.4.5\",\"pillow==11.3.0\",\"numpy==2.2.6\"]}}","Already installed");
            for(String name:List.of("sales.xlsx","chart.png","report.pdf","chinese.pdf","literal.xlsx","sales.docx","sales.pptx")){
                try(OutputStream out=Files.newOutputStream(dir.resolve(name))){g.export(name,out,60000);}
                System.out.println(name+" bytes="+Files.size(dir.resolve(name)));
            }
            try {g.call(python("while True: pass").getBytes(),600);throw new AssertionError();}
            catch(IOException e){ok(e.getMessage().equals("timeout"));ok(g.isClosed());}
        }
        inputs.clear();wheels.clear();
        try(Guest g=guest()){
            call(g,python("import os;assert not os.listdir('input');assert not os.path.exists('a.txt');print('FRESH')"),"FRESH");
            Thread t=new Thread(()->{try{Thread.sleep(500);}catch(Exception e){}g.close();});
            t.start();
            try{g.call(python("while True: pass").getBytes(),30000);throw new AssertionError();}
            catch(IOException e){ok(e.getMessage().equals("cancelled"));ok(g.isClosed());}
            t.join();
        }
        try(var s=Files.list(jobs)){ok(s.count()==0);}
        System.out.println("ALL PASS");
    }
}
