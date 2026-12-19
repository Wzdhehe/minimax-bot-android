// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;

import android.app.Service;
import android.content.Intent;
import android.os.*;
import android.os.Process;
import java.io.IOException;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * One fresh isolated process per task. No app paths, cache, network, model or
 * database handles. Only two read-only boot snapshots and two serial pipes.
 */
public final class WorkerService extends Service {
    static final String WIRE="bunny.ubuntu.isolated.v2";
    static final int START=IBinder.FIRST_CALL_TRANSACTION, STOP=START+1;
    private final AtomicBoolean started=new AtomicBoolean();
    private volatile IBinder owner;
    private final IBinder.DeathRecipient death=this::retire;
    private boolean isolated(){
        return Build.VERSION.SDK_INT>=29 && Process.isIsolated() && Process.myUid()!=getApplicationInfo().uid;
    }
    private void retire(){
        if(isolated())Process.killProcess(Process.myPid());
        else stopSelf();
    }
    private static native void boot(int kernel,int initrd,int fromHost,int toHost);

    private final Binder endpoint=new Binder(){
        @Override protected boolean onTransact(int code,Parcel request,Parcel reply,int flags)throws RemoteException{
            if(code!=START && code!=STOP)return super.onTransact(code,request,reply,flags);
            if(!isolated() || Binder.getCallingUid()!=getApplicationInfo().uid)
                throw new SecurityException("invalid_host");
            request.enforceInterface(WIRE);
            IBinder token=request.readStrongBinder();
            if(token==null)throw new SecurityException("missing_owner");
            if(code==STOP){
                if(token==owner)retire();
                return true;
            }
            if(reply==null || !started.compareAndSet(false,true))throw new IllegalStateException("busy");
            owner=token;
            try {
                token.linkToDeath(death,0);
                ParcelFileDescriptor[] fds=new ParcelFileDescriptor[4];
                for(int i=0;i<fds.length;i++){
                    fds[i]=request.readFileDescriptor();
                    if(fds[i]==null)throw new IOException();
                }
                if(request.dataAvail()!=0)throw new IOException();
                System.loadLibrary("bunny_vm_bridge");
                new Thread(()->{
                    try{
                        boot(fds[0].getFd(),fds[1].getFd(),fds[2].getFd(),fds[3].getFd());
                    } finally {
                        for(ParcelFileDescriptor fd:fds)try{fd.close();}catch(IOException ignored){}
                        retire();
                    }
                },"ubuntu-main").start();
                reply.writeNoException();
                reply.writeInt(Process.myUid());
            }catch(Exception | LinkageError e){
                retire();
            }
            return true;
        }
    };
    @Override public IBinder onBind(Intent intent){return isolated()?endpoint:null;}
    @Override public boolean onUnbind(Intent intent){retire();return false;}
    @Override public void onDestroy(){retire();super.onDestroy();}
}
