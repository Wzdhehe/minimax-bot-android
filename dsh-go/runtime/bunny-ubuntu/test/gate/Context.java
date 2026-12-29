// SPDX-License-Identifier: AGPL-3.0-only
package android.content;
import java.io.*;
import java.nio.file.*;

public class Context {
    public String sourceDir;
    public int uid=1, reads;
    public String getPackageName(){return "test.bunny.preview";}
    public File getNoBackupFilesDir(){return new File(System.getProperty("java.io.tmpdir"));}
    public Context getApplicationContext(){return this;}
    public Context getApplicationInfo(){return this;}
    public Context getAssets(){return this;}
    public InputStream open(String name)throws IOException{
        reads++;
        return Files.newInputStream(Path.of(System.getProperty("assets"),name));
    }
    public <T> T getSystemService(Class<T> type){return null;}
}
