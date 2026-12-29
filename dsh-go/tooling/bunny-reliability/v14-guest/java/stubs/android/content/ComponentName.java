package android.content;
public class ComponentName {
  private final String value;
  public ComponentName(Context context,Class<?> cls){this.value=context.getPackageName()+"/"+cls.getName();}
  public boolean equals(Object other){return other instanceof ComponentName && value.equals(((ComponentName)other).value);}
  public int hashCode(){return value.hashCode();}
  public String toString(){return value;}
}
