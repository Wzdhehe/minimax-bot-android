package android.os;
import java.io.*;
public class ParcelFileDescriptor implements Closeable {
  public static final int MODE_READ_ONLY=1;
  private final FileDescriptor fd;
  private final Closeable closeable;
  private final InputStream in;
  private final OutputStream out;
  private ParcelFileDescriptor(FileDescriptor fd,Closeable closeable,InputStream in,OutputStream out){
    this.fd=fd;this.closeable=closeable;this.in=in;this.out=out;
  }
  public static ParcelFileDescriptor open(File file,int mode)throws IOException{
    FileInputStream stream=new FileInputStream(file);
    return new ParcelFileDescriptor(stream.getFD(),stream,stream,null);
  }
  public static ParcelFileDescriptor[] createPipe()throws IOException{
    PipedInputStream in=new PipedInputStream(65536);
    PipedOutputStream out=new PipedOutputStream(in);
    ParcelFileDescriptor read=new ParcelFileDescriptor(new FileDescriptor(),in,in,null);
    ParcelFileDescriptor write=new ParcelFileDescriptor(new FileDescriptor(),out,null,out);
    return new ParcelFileDescriptor[]{read,write};
  }
  public FileDescriptor getFileDescriptor(){return fd;}
  public int getFd(){return 0;}
  public void close()throws IOException{if(closeable!=null)closeable.close();}
  public static class AutoCloseInputStream extends InputStream {
    private final InputStream in;
    public AutoCloseInputStream(ParcelFileDescriptor pfd){this.in=pfd.in;}
    public int read()throws IOException{return in.read();}
  }
  public static class AutoCloseOutputStream extends OutputStream {
    private final OutputStream out;
    public AutoCloseOutputStream(ParcelFileDescriptor pfd){this.out=pfd.out;}
    public void write(int b)throws IOException{out.write(b);}
  }
}
