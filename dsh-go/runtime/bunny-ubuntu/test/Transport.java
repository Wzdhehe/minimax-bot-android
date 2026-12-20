// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;
import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.List;

/** Test-only stdin transport. The agent must never start a host process. */
public final class Transport {
    public static void main(String[] args) throws Exception {
        Path dir=Paths.get(args[0]);
        Smoke.cache=new Cache(dir.resolve("cache"));
        try(Guest g=new Guest(new LinuxEngine(Paths.get(args[1])),dir.resolve("jobs"),Smoke.cache,
            Smoke.install(dir.resolve("boot/Image")),Smoke.install(dir.resolve("boot/root.zst")),
            List.of(),List.of())){
            var scanner=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8));
            for(String line;(line=scanner.readLine())!=null;){
                int i=line.indexOf(' ');
                byte[] response=g.call(line.substring(i+1).getBytes(StandardCharsets.UTF_8),Long.parseLong(line.substring(0,i)));
                System.out.write(response);System.out.write('\n');System.out.flush();
            }
        }
    }
}
