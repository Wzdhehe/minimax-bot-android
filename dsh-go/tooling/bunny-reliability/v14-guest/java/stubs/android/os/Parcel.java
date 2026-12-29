package android.os;
import java.io.FileDescriptor;
public class Parcel {
  public static int nextInt=0;
  public static Parcel obtain(){return new Parcel();}
  public void recycle(){}
  public void writeInterfaceToken(String name){}
  public void writeStrongBinder(IBinder binder){}
  public void writeFileDescriptor(FileDescriptor fd){}
  public IBinder readStrongBinder(){return null;}
  public ParcelFileDescriptor readFileDescriptor(){return null;}
  public int dataAvail(){return 0;}
  public void enforceInterface(String name){}
  public void writeNoException(){}
  public void readException(){}
  public void writeInt(int value){}
  public int readInt(){return nextInt;}
}
