package android.os;
public class Looper {
  private static final Looper MAIN=new Looper();
  private static final ThreadLocal<Looper> CURRENT=new ThreadLocal<>();
  private Looper(){}
  public static Looper myLooper(){Looper l=CURRENT.get();return l!=null?l:MAIN;}
  public static Looper getMainLooper(){return MAIN;}
  public static void detachCurrentThread(){CURRENT.set(new Looper());}
}
