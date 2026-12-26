// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;
import java.io.*;
import java.nio.file.*;
import java.util.concurrent.TimeUnit;

/** For Linux regression tests only. Never part of the Android source set. */
final class LinuxEngine implements Guest.Engine {
    private final Path exe;
    private volatile Process process;
    private boolean closed;
    LinuxEngine(Path exe){this.exe=exe;}
    public synchronized void start(Path image,Path initrd)throws IOException{
        if(closed || !Files.isExecutable(exe) || !exe.isAbsolute())throw new IOException("engine_missing");
        long bytes=Files.size(initrd);
        String ram=bytes<=(144L<<20)?"1024":bytes<=(192L<<20)?"1152":
            bytes<=(224L<<20)?"1280":bytes<=(256L<<20)?"1408":"1536";
        ProcessBuilder pb=new ProcessBuilder(exe.toString(),"-machine","virt","-cpu","cortex-a72",
            "-accel","tcg,tb-size=32","-m",ram,"-smp","1","-nodefaults","-no-user-config",
            "-display","none","-monitor","none","-nic","none","-no-reboot","-serial","stdio",
            "-kernel",image.toString(),"-initrd",initrd.toString(),
            "-append","console=ttyAMA0 rdinit=/init panic=1 quiet loglevel=0");
        pb.directory(initrd.getParent().toFile());
        pb.environment().clear();
        pb.environment().put("LD_LIBRARY_PATH",exe.getParent().toString());
        pb.redirectError(new File("/dev/null"));
        process=pb.start();
    }
    public InputStream output(){return process.getInputStream();}
    public OutputStream input(){return process.getOutputStream();}
    public synchronized void stop(){
        closed=true;
        if(process==null)return;
        process.destroyForcibly();
        try{process.waitFor(2,TimeUnit.SECONDS);}
        catch(InterruptedException e){Thread.currentThread().interrupt();}
    }
}
