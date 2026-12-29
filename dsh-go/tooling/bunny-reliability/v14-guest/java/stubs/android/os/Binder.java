package android.os;
public class Binder implements IBinder {
  public Binder(){}
  protected boolean onTransact(int code,Parcel data,Parcel reply,int flags)throws RemoteException{return false;}
  @Override public boolean transact(int code,Parcel data,Parcel reply,int flags)throws RemoteException{return onTransact(code,data,reply,flags);}
  @Override public void linkToDeath(DeathRecipient recipient,int flags)throws RemoteException{}
  public static int getCallingUid(){return 0;}
}
