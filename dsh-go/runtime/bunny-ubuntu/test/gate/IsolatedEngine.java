// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;
import java.nio.file.*;
import java.io.*;

// Count attempted service starts at the Android boundary. No Binder on Linux.
final class IsolatedEngine implements Guest.Engine {
    static int starts,boots;
    final LinuxEngine vm;
    IsolatedEngine(android.content.Context c){vm=new LinuxEngine(Path.of(System.getProperty("qemu")));}
    public void start(Path k,Path r)throws IOException{starts++;vm.start(k,r);}
    public void booted(){boots++;}
    public InputStream output(){return vm.output();}
    public OutputStream input(){return vm.input();}
    public void stop(){vm.stop();}
}
