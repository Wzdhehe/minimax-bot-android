// SPDX-License-Identifier: AGPL-3.0-only
package bunny.ubuntu;
import android.content.*;
import android.os.*;
import android.os.Process;
import java.io.*;
import java.nio.file.Path;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** On-demand Android engine. Never executes a process on the host UID. */
final class IsolatedEngine implements Guest.Engine,ServiceConnection {
    private static final java.util.concurrent.atomic.AtomicBoolean occupied=new java.util.concurrent.atomic.AtomicBoolean();
    private boolean acquired;
    private final Context app;
    private final Binder token=new Binder();
    private final CountDownLatch connected=new CountDownLatch(1);
    private volatile IBinder remote;
    private boolean stopped,bound;
    private InputStream output;
    private OutputStream input;
    IsolatedEngine(Context app){this.app=app;}
    @Override public void onServiceConnected(ComponentName name,IBinder service){
        if(name.equals(new ComponentName(app,WorkerService.class)))remote=service;
        connected.countDown();
    }
    @Override public void onServiceDisconnected(ComponentName name){stop();}
    @Override public void onBindingDied(ComponentName name){stop();}
    @Override public void onNullBinding(ComponentName name){stop();}
    public void start(Path kernel,Path initrd)throws IOException{
        if(Looper.myLooper()==Looper.getMainLooper())throw new IOException("io_thread_required");
        synchronized(this){
            if(stopped)throw new IOException("closed");
            if(!occupied.compareAndSet(false,true))throw new IOException("busy");
            acquired=true;
            bound=app.bindIsolatedService(new Intent(app,WorkerService.class),Context.BIND_AUTO_CREATE,
                    "u"+UUID.randomUUID().toString().replace("-",""),app.getMainExecutor(),this);
            if(!bound)throw new IOException("bind_failed");
        }
        try{
            if(!connected.await(15,TimeUnit.SECONDS)||remote==null)throw new IOException("bind_failed");
        }catch(InterruptedException e){Thread.currentThread().interrupt();throw new InterruptedIOException();}
        try(ParcelFileDescriptor image=ParcelFileDescriptor.open(kernel.toFile(),ParcelFileDescriptor.MODE_READ_ONLY);
            ParcelFileDescriptor disk=ParcelFileDescriptor.open(initrd.toFile(),ParcelFileDescriptor.MODE_READ_ONLY)){
            ParcelFileDescriptor[] toVm=ParcelFileDescriptor.createPipe();
            try(ParcelFileDescriptor read=toVm[0]){
                synchronized(this){
                    input=new ParcelFileDescriptor.AutoCloseOutputStream(toVm[1]);
                    if(stopped){input.close();throw new IOException("closed");}
                }
                ParcelFileDescriptor[] fromVm=ParcelFileDescriptor.createPipe();
                try(ParcelFileDescriptor write=fromVm[1]){
                    synchronized(this){
                        output=new ParcelFileDescriptor.AutoCloseInputStream(fromVm[0]);
                        if(stopped){output.close();throw new IOException("closed");}
                    }
                    Parcel q=Parcel.obtain(),r=Parcel.obtain();
                    try{
                        q.writeInterfaceToken(WorkerService.WIRE);q.writeStrongBinder(token);
                        for(ParcelFileDescriptor fd:new ParcelFileDescriptor[]{image,disk,read,write})
                            q.writeFileDescriptor(fd.getFileDescriptor());
                        if(!remote.transact(WorkerService.START,q,r,0))throw new IOException("worker_protocol");
                        r.readException();
                        int uid=r.readInt();
                        if(uid<=0||uid==Process.myUid())throw new IOException("not_isolated");
                    }catch(RemoteException e){throw new IOException("worker_start",e);}
                    finally {q.recycle();r.recycle();}
                }
            }
        }
    }
    @Override public void booted() throws IOException {
        Parcel q=Parcel.obtain();
        try{
            q.writeInterfaceToken(WorkerService.WIRE);
            q.writeStrongBinder(token);
            if(!remote.transact(WorkerService.BOOTED,q,null,IBinder.FLAG_ONEWAY))
                throw new IOException("worker_protocol");
        }catch(RemoteException e){throw new IOException("guest_exit",e);}
        finally{q.recycle();}
    }
    public InputStream output(){return output;}
    public OutputStream input(){return input;}
    public synchronized boolean dead(){return stopped;}
    public synchronized void stop(){
        if(stopped)return;
        stopped=true;connected.countDown();
        if(remote!=null){
            Parcel q=Parcel.obtain();
            try{
                q.writeInterfaceToken(WorkerService.WIRE);q.writeStrongBinder(token);
                remote.transact(WorkerService.STOP,q,null,IBinder.FLAG_ONEWAY);
            }catch(RemoteException|RuntimeException ignored){}finally{q.recycle();}
        }
        if(bound)try{app.unbindService(this);}catch(IllegalArgumentException ignored){}
        if(acquired)occupied.set(false);
        if(input!=null)try{input.close();}catch(IOException ignored){}
        if(output!=null)try{output.close();}catch(IOException ignored){}
    }
}
