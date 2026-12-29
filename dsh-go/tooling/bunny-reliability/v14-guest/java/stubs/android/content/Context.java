package android.content;
import android.content.pm.ApplicationInfo;
import android.content.res.AssetManager;
import java.io.File;
import java.util.concurrent.Executor;
public class Context {
  public static final int BIND_AUTO_CREATE=1;
  public Context getApplicationContext(){return this;}
  public File getNoBackupFilesDir(){return new File(".");}
  public String getPackageName(){return "";}
  public ApplicationInfo getApplicationInfo(){return new ApplicationInfo();}
  public <T> T getSystemService(Class<T> serviceClass){return null;}
  public AssetManager getAssets(){return new AssetManager();}
  public boolean bindIsolatedService(Intent service,int flags,String instanceName,Executor executor,ServiceConnection conn){return false;}
  public void unbindService(ServiceConnection conn){}
  public Executor getMainExecutor(){return Runnable::run;}
}
