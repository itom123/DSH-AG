using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace AgSetup {
  // A single aligned 32-bit display sample: step * 10000 + thousandths done.
  // No filename or account data. The window only reads it. Neither progress
  // nor mapping availability takes part in validation or commit decisions.
  internal sealed class SetupMeter : IDisposable {
    MemoryMappedFile page;
    MemoryMappedViewAccessor view;
    int last;
    internal SetupMeter() {
      try {
        using(var self=Process.GetCurrentProcess())
          page=MemoryMappedFile.CreateNew(@"Local\AG.Desktop.Progress."+self.Id,4,MemoryMappedFileAccess.ReadWrite);
        view=page.CreateViewAccessor(0,4,MemoryMappedFileAccess.Write);
      } catch (Exception) { Dispose(); }
    }
    internal void Report(int step,int thousandths) {
      int value=step*10000+Math.Max(0,Math.Min(1000,thousandths));
      lock(this) {
        if (view==null || value<=last) return;
        last=value;
        try { view.Write(0,value); } catch (Exception) { Dispose(); }
      }
    }
    public void Dispose() {
      lock(this) {
        try { if (view!=null) view.Dispose(); } catch (Exception) {}
        try { if (page!=null) page.Dispose(); } catch (Exception) {}
        view=null;
        page=null;
      }
    }
  }

  // Use the raw link data. Never invoke Resolve, ShellExecute, an old app,
  // or a command read from an uninstall record.
  [ComImport,Guid("000214F9-0000-0000-C000-000000000046"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface ShellLink {
    void GetPath([Out,MarshalAs(UnmanagedType.LPWStr)] StringBuilder path,int n,IntPtr data,uint flags);
    void GetIDList(out IntPtr list);
    void SetIDList(IntPtr list);
    void GetDescription([Out,MarshalAs(UnmanagedType.LPWStr)] StringBuilder text,int n);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetWorkingDirectory([Out,MarshalAs(UnmanagedType.LPWStr)] StringBuilder path,int n);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
    void GetArguments([Out,MarshalAs(UnmanagedType.LPWStr)] StringBuilder text,int n);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetHotkey(out short key);
    void SetHotkey(short key);
    void GetShowCmd(out int show);
    void SetShowCmd(int show);
    void GetIconLocation([Out,MarshalAs(UnmanagedType.LPWStr)] StringBuilder path,int n,out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path,int index);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path,uint reserved);
    void Resolve(IntPtr window,uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
  }
  [ComImport,Guid("00000109-0000-0000-C000-000000000046"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface PersistStream {
    void GetClassID(out Guid id);
    [PreserveSig] int IsDirty();
    void Load(IStream stream);
    void Save(IStream stream,bool clear);
    void GetSizeMax(out long size);
  }
  internal sealed class WindowsShell : Registration {
    [DllImport("ole32",PreserveSig=false)]
    static extern void CreateStreamOnHGlobal(IntPtr memory,bool free,out IStream stream);
    [DllImport("advapi32",CharSet=CharSet.Unicode)]
    static extern int RegOpenKeyTransactedW(IntPtr key,string subkey,uint options,uint access,
      out SafeRegistryHandle result,SafeFileHandle tx,IntPtr extra);
    [DllImport("advapi32",CharSet=CharSet.Unicode)]
    static extern int RegCreateKeyTransactedW(IntPtr key,string subkey,uint reserved,string cls,
      uint options,uint access,IntPtr security,out SafeRegistryHandle result,out uint disposition,SafeFileHandle tx,IntPtr extra);
    [DllImport("advapi32",CharSet=CharSet.Unicode)]
    static extern int RegOpenKeyExW(IntPtr key,string subkey,uint options,uint access,out SafeRegistryHandle result);
    [DllImport("advapi32",CharSet=CharSet.Unicode)]
    static extern int RegCreateKeyExW(IntPtr key,string subkey,uint reserved,string cls,uint options,uint access,
      IntPtr security,out SafeRegistryHandle result,out uint disposition);
    [DllImport("advapi32",CharSet=CharSet.Unicode)]
    static extern int RegDeleteKeyExW(IntPtr key,string subkey,uint access,uint reserved);
    static readonly IntPtr User=new IntPtr(unchecked((int)0x80000001));
    [DllImport("advapi32",CharSet=CharSet.Unicode)]
    static extern int RegDeleteKeyTransactedW(IntPtr key,string subkey,uint access,uint reserved,SafeFileHandle tx,IntPtr extra);
    readonly string menu,hive;
    string version,link;
    bool empty;
    byte[] replacement;
    InstallFile oldLink;
    // hive is a key prefix. Only the tests set one.
    internal WindowsShell(string menu,string hive="") { this.menu=menu; this.hive=hive; }
    static void Require(bool ok) { InstallFile.Require(ok); }
    static RegistryKey Open(Pins pins,string name,bool write=false,bool create=false) {
      uint access=write?0x2011bU:0x20119U;
      SafeRegistryHandle handle;
      uint disposition=0;
      int result=pins.Tx==null ?
        create ? RegCreateKeyExW(User,name,0,null,0,access,IntPtr.Zero,out handle,out disposition) :
          RegOpenKeyExW(User,name,8,access,out handle) :
        create ? RegCreateKeyTransactedW(User,name,0,null,0,access,IntPtr.Zero,out handle,out disposition,pins.Tx,IntPtr.Zero) :
          RegOpenKeyTransactedW(User,name,8,access,out handle,pins.Tx,IntPtr.Zero);
      if (result==2 && !create) return null;
      if (result!=0) throw new Win32Exception(result);
      if (create && disposition!=1) { handle.Dispose(); throw new InvalidDataException(); }
      return RegistryKey.FromHandle(handle,RegistryView.Registry64);
    }
    static void Delete(string name,SafeFileHandle tx) {
      int result=tx==null ? RegDeleteKeyExW(User,name,0x100,0) : RegDeleteKeyTransactedW(User,name,0x100,0,tx,IntPtr.Zero);
      if (result!=0) throw new Win32Exception(result);
    }
    public bool Transacts(SafeFileHandle tx) {
      SafeRegistryHandle handle;
      int result=RegOpenKeyTransactedW(User,"Software",0,0x20119,out handle,tx,IntPtr.Zero);
      handle.Dispose();
      return result==0;
    }
    static void Write(RegistryKey key,Dictionary<string,object> values) {
      foreach(var pair in values) key.SetValue(pair.Key,pair.Value,pair.Value is int?RegistryValueKind.DWord:RegistryValueKind.String);
    }
    static string Read(RegistryKey key,string name) {
      Require(key.GetValueKind(name)==RegistryValueKind.String);
      return (string)key.GetValue(name,null,RegistryValueOptions.DoNotExpandEnvironmentNames);
    }
    static Dictionary<string,object> Expected(Catalog c,string root,string v) {
      string exe=Path.Combine(root,c.App);
      return new Dictionary<string,object> {
        {"DisplayName",v=="0.7.1"?"AG Desktop":c.Display},{"DisplayVersion",v},{"Publisher","AG"},
        {"InstallLocation",root},{"DisplayIcon",exe},
        {"UninstallString","\""+Path.Combine(root,Catalog.Recovery)+"\""},{"NoModify",1},{"NoRepair",1}
      };
    }
    static void Match(RegistryKey key,Catalog c,string root,string v) {
      Require(key!=null && key.ValueCount==8 && key.SubKeyCount==0 && (!c.Employee || v!="0.7.1"));
      foreach(var pair in Expected(c,root,v)) {
        if (pair.Value is int) Require(key.GetValueKind(pair.Key)==RegistryValueKind.DWord && (int)key.GetValue(pair.Key)==1);
        else Require(Read(key,pair.Key)==(string)pair.Value);
      }
    }
    static bool Apart(string a,string b) {
      a=a.TrimEnd('\\')+"\\";
      b=b.TrimEnd('\\')+"\\";
      return !a.StartsWith(b,StringComparison.OrdinalIgnoreCase) && !b.StartsWith(a,StringComparison.OrdinalIgnoreCase);
    }
    string Location(Pins pins,string name) {
      using (var key=Open(pins,hive+name)) return key==null ? null : Read(key,"InstallLocation");
    }
    // A trial copy may sit beside registered installations, never inside one.
    internal void RequireApart(Catalog c,string programs,string root) {
      using (var pins=new Pins(null)) {
        foreach(string path in new[]{Path.Combine(programs,c.Edition),Path.Combine(programs,c.Other),Location(pins,c.Key),Location(pins,c.PeerKey)})
          Require(path==null || Apart(path,root));
      }
    }
    static byte[] Bytes(InstallFile h) {
      using (var stream=h.Read()) {
        Require(stream.Length<=262144);
        byte[] b=new BinaryReader(stream).ReadBytes((int)stream.Length);
        Require(b.Length==stream.Length);
        return b;
      }
    }
    internal static byte[] Shortcut(string root,string app) {
      string exe=Path.Combine(root,app);
      var obj=(ShellLink)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
      IStream stream=null;
      try {
        CreateStreamOnHGlobal(IntPtr.Zero,true,out stream);
        obj.SetPath(exe);
        obj.SetWorkingDirectory(root);
        obj.SetDescription("AG_>");
        obj.SetIconLocation(exe,0);
        obj.SetShowCmd(1);
        ((PersistStream)obj).Save(stream,true);
        System.Runtime.InteropServices.ComTypes.STATSTG info;
        stream.Stat(out info,1);
        Require(info.cbSize>0 && info.cbSize<=262144);
        var bytes=new byte[info.cbSize];
        stream.Seek(0,0,IntPtr.Zero);
        stream.Read(bytes,bytes.Length,IntPtr.Zero);
        Require(Target(bytes)==exe);
        return bytes;
      } finally {
        if (stream!=null) Marshal.FinalReleaseComObject(stream);
        Marshal.FinalReleaseComObject(obj);
      }
    }
    static string Target(byte[] bytes) {
      var obj=(ShellLink)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
      IStream stream=null;
      try {
        CreateStreamOnHGlobal(IntPtr.Zero,true,out stream);
        stream.Write(bytes,bytes.Length,IntPtr.Zero);
        stream.Seek(0,0,IntPtr.Zero);
        ((PersistStream)obj).Load(stream);
        var path=new StringBuilder(1024);
        obj.GetPath(path,1024,IntPtr.Zero,4);
        return path.ToString();
      } catch (COMException) { return ""; }
      finally {
        if (stream!=null) Marshal.FinalReleaseComObject(stream);
        Marshal.FinalReleaseComObject(obj);
      }
    }
    // The Start menu and the search index read a shortcut now and then.
    static InstallFile Hold(Pins pins,string path) {
      for(int waited=0;;waited+=100) {
        try { return pins.File(path); }
        catch(Win32Exception e) { if (e.NativeErrorCode==5 || !Disk.InUse(e)) throw; }
        if (waited>=3000) throw new Busy();
        Thread.Sleep(100);
      }
    }
    // The link is ours if it opens this program. A person may have given it an
    // icon or a shortcut key, and another program may own the name. An empty
    // file opens nothing, so nobody loses anything when it is replaced.
    bool Ours(Pins pins,Catalog c,string root) {
      pins.Folder(menu);
      link=Path.Combine(menu,c.Edition+".lnk");
      if (!pins.Exists(link)) return false;
      oldLink=Hold(pins,link);
      byte[] bytes=Bytes(oldLink);
      empty=bytes.Length==0;
      return empty || String.Equals(Target(bytes),Path.Combine(root,c.App),StringComparison.OrdinalIgnoreCase);
    }
    public string Inspect(Pins pins,Catalog c,string root) {
      string peer=Location(pins,c.PeerKey);
      Require(peer==null || Apart(peer,root));
      using(var key=Open(pins,hive+c.Key)) {
        if (key!=null) {
          version=Read(key,"DisplayVersion");
          Match(key,c,root,version);
        }
      }
      bool ours=Ours(pins,c,root);
      if (oldLink==null || (ours && (empty || version=="0.7.1"))) replacement=Shortcut(root,c.App);
      return version;
    }
    public void Publish(Pins pins,Catalog c,string root,string oldVersion) {
      Require(version==null || version==oldVersion);
      if (replacement!=null) {
        if (oldLink!=null) Retire(pins);
        var fresh=pins.File(link,false,true);
        pins.Undo(()=>{ if (!Disk.Delete(link)) throw new IOException(); });
        fresh.Write(replacement);
      }
      string name=hive+c.Key;
      using (var key=Open(pins,name,true,version==null)) {
        if (version==null) pins.Undo(()=>Delete(name,null));
        if (version!=null) Match(key,c,root,version);
        if (version!=c.Current.Version) {
          if (version!=null) pins.Undo(()=>{ using (var old=Open(pins,name,true)) Write(old,Expected(c,root,version)); });
          Write(key,Expected(c,root,c.Current.Version));
        }
        Match(key,c,root,c.Current.Version);
      }
    }
    public bool Owns(Pins pins,Catalog c,string root) {
      using (var key=Open(pins,hive+c.Key)) {
        if (key==null || !String.Equals(Read(key,"InstallLocation"),root,StringComparison.OrdinalIgnoreCase)) return false;
        Match(key,c,root,c.Current.Version);
        return true;
      }
    }
    public void Withdraw(Pins pins,Catalog c,string root) {
      if (Ours(pins,c,root)) Retire(pins);
      string name=hive+c.Key;
      Delete(name,pins.Tx);
      pins.Undo(()=>{ using (var key=Open(pins,name,true,true)) Write(key,Expected(c,root,c.Current.Version)); });
    }
    void Retire(Pins pins) {
      byte[] bytes=Bytes(oldLink);
      string path=link;
      bool locked=oldLink.ReadOnly;
      oldLink.Retire();
      oldLink.Dispose();
      pins.Undo(()=>{
        using(var file=new FileStream(path,FileMode.CreateNew)) file.Write(bytes,0,bytes.Length);
        if (locked) File.SetAttributes(path,FileAttributes.ReadOnly);
      });
    }

    // install <folder> <uninstaller>   the registered edition
    // trial <folder> <uninstaller>     a new folder, no registration
    // remove <folder> <uninstaller>
    // Setup places payload.bin beside this program.
    // 0 done, 2 refused, 3 in use, 4 unknown state, 5 failed. Only 0 and 4
    // can have changed anything.
    [STAThread]
    static int Main(string[] args) {
      try {
        Require(IntPtr.Size==8 && args.Length==3);
        string command=args[0],root=args[1],uninstaller=args[2];
        Require(command=="install" || command=="trial" || command=="remove");
        string home=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string menu=Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        Require(Path.IsPathRooted(home) && Path.IsPathRooted(menu) && root.Length<=66);
        string programs=Path.Combine(home,"Programs"),own=AppDomain.CurrentDomain.BaseDirectory;
        var c=Catalog.Read();
        var shell=new WindowsShell(menu);
        bool first;
        using(var meter=new SetupMeter())
        using(new Mutex(true,@"Local\AG.Desktop.Setup."+c.Edition.Replace(' ','.'),out first)) {
          if (!first) throw new Busy();
          if (command=="remove") {
            new Engine(c,root,shell,null,meter.Report).Remove(uninstaller);
            return 0;
          }
          if (command=="install") Require(root==Path.Combine(programs,c.Edition));
          else shell.RequireApart(c,programs,root);
          using(var payload=new Payload(Path.Combine(own,"payload.bin")))
            new Engine(c,root,command=="install" ? shell : null,null,meter.Report).Install(payload,uninstaller);
        }
        return 0;
      } catch (RollbackFailure) { return 4; }
      catch (Busy) { return 3; }
      catch (InvalidDataException) { return 2; }
      catch { return 5; }
    }
  }
}
