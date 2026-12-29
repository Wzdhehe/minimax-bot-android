package android.os;
public class Process {
  public static Boolean is64BitOverride=null;
  public static int myUidValue=10001;
  public static boolean isIsolatedValue=false;
  public static boolean is64Bit(){return is64BitOverride!=null?is64BitOverride:true;}
  public static int myUid(){return myUidValue;}
  public static int myPid(){return 1234;}
  public static boolean isIsolated(){return isIsolatedValue;}
  public static void killProcess(int pid){}
}
