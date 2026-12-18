using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace AgSetup {
  // A single aligned 32-bit display sample. No filename or account data.
  // The receiver only reads. Neither progress nor mapping availability
  // participates in validation, process exit or commit decisions.
  internal sealed class SetupMeter : IDisposable {
    MemoryMappedFile page;
    MemoryMappedViewAccessor view;
    readonly Stopwatch clock=Stopwatch.StartNew();
    int lastPhase;
    internal SetupMeter() {
      try {
        using(var self=Process.GetCurrentProcess())
          page=MemoryMappedFile.CreateNew(@"Local\AG.Desktop.Progress."+self.Id,4,MemoryMappedFileAccess.ReadWrite);
        view=page.CreateViewAccessor(0,4,MemoryMappedFileAccess.Write);
      } catch (Exception) { Dispose(); }
    }
    internal void Report(int phase,int count) {
      if (view==null || (phase==lastPhase && clock.ElapsedMilliseconds<125)) return;
      try {
        view.Write(0,phase*100000000+count);
        clock.Restart();
        lastPhase=phase;
      } catch (Exception) { Dispose(); }
    }
    public void Dispose() {
      try { if (view!=null) view.Dispose(); } catch (Exception) {}
      try { if (page!=null) page.Dispose(); } catch (Exception) {}
      view=null;
      page=null;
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
    static readonly IntPtr User=new IntPtr(unchecked((int)0x80000001));
    readonly string menu;
    string version,link,peerLocation;
    byte[] replacement;
    InstallFile oldLink,peerLink;
    internal WindowsShell(string menu) { this.menu=menu; }
    static void Require(bool ok) { InstallFile.Require(ok); }
    static RegistryKey Open(Pins pins,string name,bool write=false,bool create=false) {
      uint access=write?0x2011bU:0x20119U;
      SafeRegistryHandle handle;
      uint disposition=0;
      int result=create?
        RegCreateKeyTransactedW(User,name,0,null,0,access,IntPtr.Zero,out handle,out disposition,pins.Tx,IntPtr.Zero):
        RegOpenKeyTransactedW(User,name,8,access,out handle,pins.Tx,IntPtr.Zero);
      if (result==2 && !create) return null;
      if (result!=0) throw new Win32Exception(result);
      if (create && disposition!=1) { handle.Dispose(); throw new InvalidDataException(); }
      return RegistryKey.FromHandle(handle,RegistryView.Registry64);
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
    static string Peer(Pins pins,Catalog c,string root) {
      using (var key=Open(pins,c.PeerKey)) {
        if (key==null) return null;
        string path=Read(key,"InstallLocation");
        Require(path==Path.Combine(Path.GetDirectoryName(root),c.Other));
        pins.Folder(path);
        return path;
      }
    }
    static byte[] Bytes(InstallFile h) {
      using (var stream=h.Read()) {
        Require(stream.Length>0 && stream.Length<=262144);
        byte[] b=new BinaryReader(stream).ReadBytes((int)stream.Length);
        Require(b.Length==stream.Length);
        return b;
      }
    }
    internal static byte[] Shortcut(string root,string app,byte[] bytes,bool legacy) {
      string exe=Path.Combine(root,app);
      var obj=(ShellLink)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
      IStream stream=null;
      try {
        CreateStreamOnHGlobal(IntPtr.Zero,true,out stream);
        if (bytes==null) {
          obj.SetPath(exe);
          obj.SetWorkingDirectory(root);
          if (!legacy) { obj.SetDescription("AG_>"); obj.SetIconLocation(exe,0); }
          obj.SetShowCmd(1);
          ((PersistStream)obj).Save(stream,true);
          System.Runtime.InteropServices.ComTypes.STATSTG info;
          stream.Stat(out info,1);
          Require(info.cbSize>0 && info.cbSize<=262144);
          bytes=new byte[info.cbSize];
          stream.Seek(0,0,IntPtr.Zero);
          stream.Read(bytes,bytes.Length,IntPtr.Zero);
        } else {
          stream.Write(bytes,bytes.Length,IntPtr.Zero);
          stream.Seek(0,0,IntPtr.Zero);
          ((PersistStream)obj).Load(stream);
        }
        var b=new StringBuilder(1024);
        obj.GetPath(b,1024,IntPtr.Zero,4);
        Require(b.ToString()==exe);
        obj.GetArguments(b.Clear(),1024);
        Require(b.Length==0);
        obj.GetWorkingDirectory(b.Clear(),1024);
        Require(b.ToString()==root);
        obj.GetDescription(b.Clear(),1024);
        Require(b.ToString()==(legacy?"":"AG_>"));
        int index,show;
        short hotkey;
        obj.GetIconLocation(b.Clear(),1024,out index);
        obj.GetShowCmd(out show);
        obj.GetHotkey(out hotkey);
        Require(b.ToString()==(legacy?"":exe) && index==0 && show==1 && hotkey==0);
        return bytes;
      } finally {
        if (stream!=null) Marshal.FinalReleaseComObject(stream);
        Marshal.FinalReleaseComObject(obj);
      }
    }
    public string Inspect(Pins pins,Catalog c,string root) {
      peerLocation=Peer(pins,c,root);
      using(var key=Open(pins,c.Key)) {
        if (key!=null) {
          version=Read(key,"DisplayVersion");
          Match(key,c,root,version);
        }
      }
      pins.Folder(menu);
      string peerPath=Path.Combine(menu,c.Other+".lnk");
      if (pins.Exists(peerPath)) {
        peerLink=pins.File(peerPath,true);
        string peer=Path.Combine(Path.GetDirectoryName(root),c.Other);
        bool legacy=false;
        if (c.Employee) {
          using (var key=Open(pins,c.PeerKey)) legacy=key!=null && Read(key,"DisplayVersion")=="0.7.1";
        }
        Shortcut(peer,c.Other+".exe",Bytes(peerLink),legacy);
      }
      link=Path.Combine(menu,c.Edition+".lnk");
      if (pins.Exists(link)) {
        oldLink=pins.File(link);
        Shortcut(root,c.App,Bytes(oldLink),version=="0.7.1");
      }
      if (oldLink==null || version=="0.7.1") replacement=Shortcut(root,c.App,null,false);
      return version;
    }
    public void Publish(Pins pins,Catalog c,string root,string oldVersion) {
      Require(Peer(pins,c,root)==peerLocation && (version==null || version==oldVersion));
      if(peerLink!=null) peerLink.Check();
      else Require(!pins.Exists(Path.Combine(menu,c.Other+".lnk")));
      if (replacement!=null) {
        if (oldLink!=null) { oldLink.Retire(); oldLink.Dispose(); }
        var revised=pins.File(link,false,true);
        revised.Write(replacement);
        Shortcut(root,c.App,Bytes(revised),false);
      } else oldLink.Check();
      using (var key=Open(pins,c.Key,true,version==null)) {
        if (version!=null) Match(key,c,root,version);
        if (version!=c.Current.Version) {
          foreach(var pair in Expected(c,root,c.Current.Version)) {
            if (version!=null && pair.Key!="DisplayName" && pair.Key!="DisplayVersion") continue;
            key.SetValue(pair.Key,pair.Value,pair.Value is int?RegistryValueKind.DWord:RegistryValueKind.String);
          }
        }
        Match(key,c,root,c.Current.Version);
      }
      using (var key=Open(pins,c.Key)) Match(key,c,root,c.Current.Version);
    }

    [STAThread]
    static int Main(string[] args) {
      try {
        Require(IntPtr.Size==8 && (args.Length==1 || args.Length==3));
        var c=Catalog.Read();
        string digest=null;
        string home=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string menu=Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        Require(Path.IsPathRooted(home) && Path.IsPathRooted(menu));
        string programs=Path.Combine(home,"Programs");
        Require(Path.Combine(programs,c.Edition).Length<=66);
        string stage=null;
        if (args[0]=="apply") {
          Require(args.Length==3 && Regex.IsMatch(args[2],@"\A[0-9A-F]{8}\z"));
          digest=args[1].ToLowerInvariant();
          Require(Regex.IsMatch(digest,@"\A[a-f0-9]{64}\z"));
          c.Current.Uninstaller=digest;
          stage=Path.Combine(programs,(c.Employee?"M":"P")+args[2]);
        } else Require(args.Length==1 && args[0]=="check");
        var exchange=new Exchange(c,programs,new WindowsShell(menu));
        if (stage==null) exchange.Run(null,null,_=>{});
        else using(var meter=new SetupMeter()) exchange.Run(stage,digest,_=>{},meter.Report);
        return 0;
      } catch (RollbackFailure) { return 4; }
      catch (Win32Exception e) {
        return (e.NativeErrorCode==32 || e.NativeErrorCode==33 || e.NativeErrorCode==6800)?3:2;
      } catch { return 2; }
    }
  }
}
