package android.app;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.os.IBinder;
public class Service {
  private ApplicationInfo info=new ApplicationInfo();
  public int onStartCommand(Intent intent,int flags,int startId){return 0;}
  public IBinder onBind(Intent intent){return null;}
  public boolean onUnbind(Intent intent){return false;}
  public void onDestroy(){}
  public ApplicationInfo getApplicationInfo(){return info;}
  public void stopSelf(){}
}
