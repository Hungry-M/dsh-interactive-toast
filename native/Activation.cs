using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using Microsoft.Win32;

namespace InteractiveToast {
  // Windows SDK notificationactivationcallback.h. Read the input pairs only for our text box.
  [ComVisible(true), Guid("53E31837-6600-4A81-9395-75CFFE746F94"),
   InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface INotificationActivationCallback {
    void Activate([MarshalAs(UnmanagedType.LPWStr)]string appId,
      [MarshalAs(UnmanagedType.LPWStr)]string args, IntPtr data, uint count);
  }
  [ComVisible(true), Guid("47EF39E9-D62A-434F-AC10-683BD7288A02"), ClassInterface(ClassInterfaceType.None)]
  public sealed class Activation : INotificationActivationCallback {
    public void Activate(string appId,string args,IntPtr data,uint count) {
      if(appId!=Identity.Id || String.IsNullOrEmpty(args) || count>5) return;
      string draft="";
      for(int i=0; data!=IntPtr.Zero && i<count; i++) {
        var offset=i*2*IntPtr.Size;
        if(Marshal.PtrToStringUni(Marshal.ReadIntPtr(data,offset))=="draft")
          draft=Marshal.PtrToStringUni(Marshal.ReadIntPtr(data,offset+IntPtr.Size))??"";
      }
      Bridge.Action(args,draft);
    }
  }

  [ComImport,Guid("000214F9-0000-0000-C000-000000000046"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellLinkW {
    void GetPath(); void GetIDList(); void SetIDList(); void GetDescription();
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)]string value);
    void GetWorkingDirectory(); void SetWorkingDirectory(); void GetArguments();
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)]string value);
    void GetHotkey(); void SetHotkey(); void GetShowCmd(); void SetShowCmd(); void GetIconLocation();
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)]string path,int index);
    void SetRelativePath(); void Resolve();
    void SetPath([MarshalAs(UnmanagedType.LPWStr)]string value);
  }
  [StructLayout(LayoutKind.Sequential, Pack=4)]
  struct Key {public Guid fmt;public uint id;}
  [StructLayout(LayoutKind.Explicit, Size=24)]
  struct Value {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr ptr;
  }
  [ComImport,Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    void GetCount(); void GetAt(); void GetValue();
    void SetValue(ref Key key,ref Value value); void Commit();
  }

  sealed class Identity : IDisposable {
    public const string Id="Dsh.InteractiveToast.Desktop";
    public const string DisplayName="DeepSeek Harness";
    // Use only the installed desktop host's assets. None are shipped in the bundle.
    static readonly string Resources=FindResources();
    public static string IconFile { get { return Asset("tray.ico"); } }
    static string Asset(string name) {
      if(Resources==null) return null;
      var path=Path.Combine(Resources,name);
      return File.Exists(path)?path:null;
    }
    static string FindResources() {
      int session;
      using(var self=System.Diagnostics.Process.GetCurrentProcess())session=self.SessionId;
      string found=null;
      foreach(var p in System.Diagnostics.Process.GetProcessesByName("DeepSeek Harness")) using(p) {
        if(found!=null) continue;
        try {
          if(p.SessionId!=session)continue;
          var exe=p.MainModule.FileName;
          if(!String.Equals(Path.GetFileName(exe),"DeepSeek Harness.exe",StringComparison.OrdinalIgnoreCase))continue;
          var dir=Path.Combine(Path.GetDirectoryName(exe),"resources");
          if(File.Exists(Path.Combine(dir,"app.asar")) && File.Exists(Path.Combine(dir,"icon.png"))) found=dir;
        } catch(InvalidOperationException) {} catch(System.ComponentModel.Win32Exception) {}
      }
      return found;
    }
    static readonly Guid Cls=typeof(Activation).GUID;
    static readonly string RegApp=@"Software\Classes\AppUserModelId\"+Id;
    static readonly string RegCom=@"Software\Classes\CLSID\"+Cls.ToString("B");
    static readonly string Link=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"DSH Interactive Toast.lnk");
    static readonly string Exe=System.Windows.Forms.Application.ExecutablePath;
    static readonly string Marker="InteractiveToastOwner";
    readonly RegistrationServices service=new RegistrationServices();
    int cookie=-1;
    static void Put(IPropertyStore store,uint id,ushort vt,IntPtr pointer) {
      var key=new Key{fmt=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),id=id};
      var value=new Value{vt=vt,ptr=pointer};
      try { store.SetValue(ref key,ref value); }
      finally {Marshal.FreeCoTaskMem(pointer);}
    }
    static void CreateLink() {
      var obj=Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
      try {
        var link=(IShellLinkW)obj;
        link.SetPath(Exe);
        link.SetArguments("--open");
        link.SetDescription(DisplayName);
        if(IconFile!=null) link.SetIconLocation(IconFile,0);
        var store=(IPropertyStore)obj;
        Put(store,5,31,Marshal.StringToCoTaskMemUni(Id));
        var mem=Marshal.AllocCoTaskMem(16);
        Marshal.StructureToPtr(Cls,mem,false);
        Put(store,26,72,mem);
        store.Commit();
        ((IPersistFile)obj).Save(Link,true);
      } finally {Marshal.ReleaseComObject(obj);}
    }
    static bool Owned(string path) {
      using(var key=Registry.CurrentUser.OpenSubKey(path))
        return key!=null && String.Equals(key.GetValue(Marker) as string,Exe,StringComparison.OrdinalIgnoreCase);
    }
    public void Register() {
      cookie=service.RegisterTypeForComClients(typeof(Activation),RegistrationClassContext.LocalServer,RegistrationConnectionType.MultipleUse);
      if(File.Exists(Link) && !Owned(RegApp)) throw new Exception("开始菜单存在同名快捷方式");
      foreach(var name in new [] {RegApp,RegCom}) {
        using(var existing=Registry.CurrentUser.OpenSubKey(name))
          if(existing!=null && !Owned(name)) throw new Exception("通知身份已被占用");
      }
      using(var com=Registry.CurrentUser.CreateSubKey(RegCom)) {
        com.SetValue(Marker,Exe);
        using(var cmd=com.CreateSubKey("LocalServer32")) cmd.SetValue("","\""+Exe+"\" --activate");
      }
      using(var app=Registry.CurrentUser.CreateSubKey(RegApp)) {
        app.SetValue(Marker,Exe);
        app.SetValue("DisplayName",DisplayName);
        var icon=Asset("icon.png");
        if(icon!=null) {
          app.SetValue("IconUri",icon);
          app.SetValue("IconBackgroundColor","00000000");
        } else {
          app.DeleteValue("IconUri",false);
          app.DeleteValue("IconBackgroundColor",false);
        }
        app.SetValue("CustomActivator",Cls.ToString("B"));
        app.SetValue("ShowInSettings",1,RegistryValueKind.DWord);
      }
      CreateLink();
    }
    public static void Cleanup() {
      if(Owned(RegApp)) {
        if(File.Exists(Link)) File.Delete(Link);
        Registry.CurrentUser.DeleteSubKey(RegApp,false);
      }
      if(Owned(RegCom)) {
        Registry.CurrentUser.DeleteSubKey(RegCom+@"\LocalServer32",false);
        Registry.CurrentUser.DeleteSubKey(RegCom,false);
      }
    }
    public void Dispose() {
      if(cookie>=0) service.UnregisterTypeForComClients(cookie);
      try { Cleanup(); } catch(Exception e) {Bridge.Status("dit:unregisterError · 0x"+e.HResult.ToString("X8"));}
    }
  }
}
