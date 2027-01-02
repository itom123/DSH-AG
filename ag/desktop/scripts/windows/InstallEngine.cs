// Install, upgrade, repair and remove by swapping whole folders.
//
// The new version is unpacked and checked in a private folder next to the
// installation. One kernel transaction then renames the old folder away,
// renames the new one into place, carries over files the setup does not know,
// and publishes the shortcut and registration. Closing the transaction without
// a commit, including by process termination, undoes all of it. Old files are
// deleted only after the commit, and only if a release catalogue names them
// and they have not changed since they were installed.
//
// Some computers cannot run such transactions, for example when Windows has
// stopped them after an error. There the same steps run one by one and are
// reversed if one fails. The next setup repairs a run that was cut off.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace AgSetup {
  internal sealed class RollbackFailure : IOException {}
  // Another program is using the installation. Nothing was changed.
  internal sealed class Busy : IOException {}

  internal struct Entry { internal long Size,Created,Written,Changed; internal bool Link; }
  internal sealed class Tree {
    internal readonly Dictionary<string,Entry> Files=new Dictionary<string,Entry>(StringComparer.OrdinalIgnoreCase);
    internal readonly Dictionary<string,Entry> Folders=new Dictionary<string,Entry>(StringComparer.OrdinalIgnoreCase);
  }

  internal static class Disk {
    [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string name,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
    [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool CreateDirectoryW(string name,IntPtr security);
    [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool CreateDirectoryTransactedW(string template,string name,IntPtr security,SafeFileHandle tx);
    [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool RemoveDirectoryW(string name);
    [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool MoveFileExW(string from,string to,uint flags);
    [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool MoveFileTransactedW(string from,string to,IntPtr progress,IntPtr data,uint flags,SafeFileHandle tx);
    [DllImport("kernel32",SetLastError=true)]
    static extern bool SetFileTime(SafeFileHandle file,IntPtr created,IntPtr accessed,ref long written);
    [DllImport("kernel32",SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle file,int kind,byte[] data,int size);
    [DllImport("kernel32",SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle file,int kind,byte[] data,int size);
    [DllImport("ntdll")]
    static extern int NtFlushBuffersFileEx(SafeFileHandle file,uint flags,IntPtr parameters,uint size,IntPtr[] status);
    const uint OpenLink=0x00200000,OpenFolder=0x02000000;

    internal static Exception Last() { return new Win32Exception(Marshal.GetLastWin32Error()); }
    internal static string Full(string path) {
      InstallFile.Require(path.Length>3 && path[1]==':' && path[2]=='\\' && !path.Contains("/") && !path.Contains(@"\\"));
      return @"\\?\"+path;
    }
    static SafeFileHandle Open(string path,uint access,uint share,uint create,uint flags) {
      var handle=CreateFileW(Full(path),access,share,IntPtr.Zero,create,flags,IntPtr.Zero);
      if (handle.IsInvalid) throw Last();
      return handle;
    }
    internal static FileStream Create(string path) {
      return new FileStream(Open(path,0x40000000,0,1,OpenLink),FileAccess.Write,1<<16);
    }
    // Hand a file to the drive without waiting until the drive has stored it.
    // A later Flush(true) on any file waits for everything handed over before.
    internal static void Send(FileStream file) {
      file.Flush();
      if (NtFlushBuffersFileEx(file.SafeFileHandle,2,IntPtr.Zero,0,new IntPtr[2])!=0) file.Flush(true);
    }
    internal static void Stamp(SafeFileHandle file,long written) {
      if (!SetFileTime(file,IntPtr.Zero,IntPtr.Zero,ref written)) throw Last();
    }
    internal static void Folder(string path,SafeFileHandle tx=null) {
      if (!(tx==null ? CreateDirectoryW(Full(path),IntPtr.Zero) : CreateDirectoryTransactedW(null,Full(path),IntPtr.Zero,tx)))
        throw Last();
    }
    internal static FileStream Read(string path) {
      return new FileStream(Open(path,0x80000000,1,3,OpenLink),FileAccess.Read,1<<16);
    }
    internal static string Hash(string path) {
      using(var file=Read(path))
      using(var sha=new SHA256CryptoServiceProvider()) return InstallFile.Hex(sha.ComputeHash(file));
    }
    // A running program keeps its image mapped, which refuses write access.
    // Nothing else shows it: Windows renames the folder of a running program.
    // A read-only file always refuses write access, so lift that for the test.
    internal static void Probe(string path) {
      var attributes=File.GetAttributes(path);
      bool locked=(attributes&FileAttributes.ReadOnly)!=0;
      if (locked) File.SetAttributes(path,attributes&~FileAttributes.ReadOnly);
      try { Writable(path); }
      finally { if (locked) File.SetAttributes(path,attributes); }
    }
    // Allow a moment for a program that is just closing.
    static void Writable(string path) {
      for(int waited=0;;waited+=100) {
        try { Open(path,0x80000002,0,3,OpenLink).Dispose(); return; }
        catch(Win32Exception e) { if (!InUse(e)) throw; }
        if (waited>=3000) throw new Busy();
        Thread.Sleep(100);
      }
    }
    internal static bool InUse(Win32Exception e) {
      return e.NativeErrorCode==5 || e.NativeErrorCode==32 || e.NativeErrorCode==33 || e.NativeErrorCode==1224 || e.NativeErrorCode==6800;
    }
    // Scanners and indexers hold a new file for a moment. Windows refuses to
    // rename a folder while any file inside it is open.
    internal static void Move(string from,string to,SafeFileHandle tx,int patience) {
      for(int waited=0;;waited+=100) {
        if (tx==null ? MoveFileExW(Full(from),Full(to),0) :
          MoveFileTransactedW(Full(from),Full(to),IntPtr.Zero,IntPtr.Zero,0,tx)) return;
        var error=new Win32Exception(Marshal.GetLastWin32Error());
        if (!InUse(error)) throw error;
        if (waited>=patience) throw new Busy();
        Thread.Sleep(100);
      }
    }
    // POSIX deletion frees the name at once, even while a scanner reads the
    // file, and ignores the read-only attribute.
    internal static bool Delete(string path) {
      using(var handle=CreateFileW(Full(path),0x10000,7,IntPtr.Zero,3,OpenLink,IntPtr.Zero))
        return !handle.IsInvalid && (SetFileInformationByHandle(handle,21,new byte[]{0x13,0,0,0},4) ||
          SetFileInformationByHandle(handle,4,new byte[]{1},1));
    }
    internal static bool DeleteFolder(string path) { return RemoveDirectoryW(Full(path)); }

    // List a folder once per directory, without opening files and without
    // entering links. ChangeTime moves on any edit and cannot be set by copying.
    internal static Tree Scan(string root) {
      var tree=new Tree();
      var pending=new Stack<string>();
      pending.Push("");
      var buffer=new byte[1<<16];
      while(pending.Count>0) {
        string folder=pending.Pop();
        string path=folder=="" ? root : root+"\\"+folder;
        using(var handle=Open(path,1,7,3,OpenLink|OpenFolder)) {
          for(int kind=15;;kind=14) {
            if (!GetFileInformationByHandleEx(handle,kind,buffer,buffer.Length)) {
              if (Marshal.GetLastWin32Error()==18) break;
              throw Last();
            }
            for(int at=0;;) {
              int next=BitConverter.ToInt32(buffer,at);
              uint attributes=BitConverter.ToUInt32(buffer,at+56);
              string name=Encoding.Unicode.GetString(buffer,at+68,BitConverter.ToInt32(buffer,at+60));
              if (name!="." && name!="..") {
                string relative=folder=="" ? name : folder+"\\"+name;
                var entry=new Entry { Created=BitConverter.ToInt64(buffer,at+8),Written=BitConverter.ToInt64(buffer,at+24),Changed=BitConverter.ToInt64(buffer,at+32),Size=BitConverter.ToInt64(buffer,at+40),Link=(attributes&0x400)!=0 };
                if ((attributes&0x10)!=0) {
                  tree.Folders.Add(relative,entry);
                  if (!entry.Link) pending.Push(relative);
                } else tree.Files.Add(relative,entry);
              }
              if (next==0) break;
              at+=next;
            }
          }
        }
      }
      return tree;
    }
  }

  internal interface Registration {
    // Whether the records can take part in a transaction on this computer.
    bool Transacts(SafeFileHandle tx);
    // The installed version, or null. Throws if the records are not ours.
    string Inspect(Pins pins,Catalog catalog,string root);
    void Publish(Pins pins,Catalog catalog,string root,string oldVersion);
    // False for a private copy, whose removal must not touch the records.
    bool Owns(Pins pins,Catalog catalog,string root);
    void Withdraw(Pins pins,Catalog catalog,string root);
  }

  internal sealed class Engine {
    [DllImport("KtmW32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern SafeFileHandle CreateTransaction(IntPtr attributes,IntPtr id,uint flags,uint level,uint options,uint timeout,string name);
    [DllImport("KtmW32",SetLastError=true)]
    static extern bool CommitTransaction(SafeFileHandle tx);
    [DllImport("KtmW32",SetLastError=true)]
    static extern bool RollbackTransaction(SafeFileHandle tx);

    internal const int Checking=1,Copying=2,Saving=3,Cleaning=4;
    const string Marker="ag-setup.tmp";
    // How long to wait for scanners and indexers. A running AG is found sooner.
    internal static int Patience=30000;
    readonly Catalog catalog;
    readonly string root,parent;
    readonly Registration shell;
    readonly Action<string> boundary;
    readonly Action<int,int> meter;
    readonly int threads=Math.Max(1,Math.Min(4,Environment.ProcessorCount));

    // shell is null for a silent trial. It installs to a new folder only.
    internal Engine(Catalog catalog,string root,Registration shell,Action<string> boundary=null,Action<int,int> meter=null) {
      this.catalog=catalog;
      this.root=root;
      this.shell=shell;
      this.boundary=boundary ?? (_=>{});
      this.meter=meter ?? ((_,__)=>{});
      parent=Path.GetDirectoryName(root);
      InstallFile.Require(!String.IsNullOrEmpty(parent) && Path.GetFullPath(root)==root);
    }
    static void Require(bool valid) { InstallFile.Require(valid); }
    // The folder part of a name below the program folder, or "". The .NET
    // method refuses long paths, and a person's own file may have one.
    static string Above(string name) { return name.Substring(0,Math.Max(0,name.LastIndexOf('\\'))); }
    static HashSet<string> Parents(IEnumerable<string> names) {
      var all=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      foreach(string name in names)
        for(string folder=Above(name);folder!="" && all.Add(folder);) folder=Above(folder);
      return all;
    }
    string Beside(string name) { return parent+"\\"+name; }
    string Private() {
      var id=new byte[4];
      using(var random=RandomNumberGenerator.Create()) random.GetBytes(id);
      return Beside((catalog.Employee?"M":"P")+InstallFile.Hex(id).ToUpperInvariant());
    }

    // The program and the ASAR are independent evidence, and together they
    // outrank the registration. If one is missing, the registration and a
    // known uninstaller must both agree.
    Release Identify(string folder,Tree tree,string version) {
      Require(!tree.Files.ContainsKey(catalog.Other+".exe"));
      var known=new Dictionary<string,string>();
      foreach(string name in new[]{catalog.App,Catalog.Asar,Catalog.Recovery})
        if (tree.Files.ContainsKey(name)) known.Add(name,Disk.Hash(folder+"\\"+name));
      bool app=known.ContainsKey(catalog.App),asar=known.ContainsKey(Catalog.Asar);
      Require((app && asar) || ((app || asar) && version!=null && known.ContainsKey(Catalog.Recovery)));
      foreach(var release in catalog.Releases) {
        if (!(app && asar) && release.Version!=version) continue;
        if (known.All(pair=>(pair.Key==Catalog.Recovery ? release.Uninstaller : release.Files[pair.Key])==pair.Value)) return release;
      }
      throw new InvalidDataException("Unrecognized installation");
    }
    bool Managed(Tree tree) {
      return tree.Files.Keys.Any(name=>String.Equals(name,Catalog.Recovery,StringComparison.OrdinalIgnoreCase) ||
        catalog.Releases.Any(release=>release.Files.ContainsKey(name)));
    }

    // Names in the old folder that no release put there. A folder is carried
    // as a whole unless the next version has a folder of the same name. Empty
    // folders are left behind, because packages contain some of their own.
    static List<string> Extras(Tree tree,Release prior,ICollection<string> files,HashSet<string> folders) {
      var extras=new List<string>();
      var known=prior==null ? new HashSet<string>(StringComparer.OrdinalIgnoreCase) : Parents(prior.Files.Keys);
      var whole=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
      var links=tree.Folders.Where(pair=>pair.Value.Link).Select(pair=>pair.Key).ToList();
      var filled=Parents(tree.Files.Keys.Concat(links));
      filled.UnionWith(links);
      foreach(var folder in tree.Folders.OrderBy(pair=>pair.Key.Length)) {
        string above=Above(folder.Key);
        if (whole.Contains(above)) { whole.Add(folder.Key); continue; }
        if (known.Contains(folder.Key) || folders.Contains(folder.Key)) { Require(!folder.Value.Link); continue; }
        if (!filled.Contains(folder.Key)) continue;
        Require(!files.Contains(folder.Key));
        whole.Add(folder.Key);
        extras.Add(folder.Key);
      }
      foreach(string name in tree.Files.Keys) {
        if (whole.Contains(Above(name))) continue;
        if (prior!=null && (prior.Files.ContainsKey(name) || String.Equals(name,Catalog.Recovery,StringComparison.OrdinalIgnoreCase))) continue;
        Require(!files.Contains(name) && !folders.Contains(name) && !String.Equals(name,Catalog.Recovery,StringComparison.OrdinalIgnoreCase));
        extras.Add(name);
      }
      return extras;
    }

    static SafeFileHandle Begin() { return CreateTransaction(IntPtr.Zero,IntPtr.Zero,0,0,0,0,"AG Desktop"); }
    // Try both kinds of change in a transaction that is always abandoned.
    bool Transacts() {
      using(var tx=Begin()) {
        if (tx.IsInvalid) return false;
        try { Disk.Folder(Private(),tx); } catch(Win32Exception) { return false; }
        return shell==null || shell.Transacts(tx);
      }
    }
    void Transact(Action<Pins> work) {
      using(var tx=Transacts() ? Begin() : null)
      using(var pins=new Pins(tx)) {
        if (tx!=null && tx.IsInvalid) throw Disk.Last();
        bool commit=false;
        try {
          work(pins);
          pins.Dispose();
          if (tx!=null && !CommitTransaction(tx)) throw Disk.Last();
          commit=true;
        } finally {
          if (!commit) {
            bool undone=true;
            try { pins.Revert(); } catch(Exception) { undone=false; }
            if (tx!=null && !RollbackTransaction(tx)) undone=false;
            if (!undone) throw new RollbackFailure();
          }
        }
      }
    }
    static void Move(Pins pins,string from,string to,int patience) {
      Disk.Move(from,to,pins.Tx,patience);
      pins.Undo(()=>Disk.Move(to,from,null,Patience));
    }
    static void Folder(Pins pins,string path) {
      Disk.Folder(path,pins.Tx);
      pins.Undo(()=>{ if (!Disk.DeleteFolder(path)) throw Disk.Last(); });
    }

    internal void Install(Payload payload,string uninstaller) {
      var next=catalog.Current;
      string recovery=Disk.Hash(uninstaller);
      Require(payload.Items.Length==next.Files.Count &&
        payload.Items.Select(item=>item.Name).Distinct(StringComparer.OrdinalIgnoreCase).Count()==next.Files.Count &&
        payload.Items.All(item=>next.Files.ContainsKey(item.Name)));
      next.Uninstaller=recovery;
      meter(Checking,0);
      string stage=Private(),old=stage+"~";
      Release prior=null;
      bool replaced=false;
      try {
        using(var above=new Pins(null)) {
          above.Folder(parent,true);
          if (shell!=null) Leftovers();
          Transact(pins=>{
            string version=shell==null ? null : shell.Inspect(pins,catalog,root);
            var tree=InstallFile.Present(root) ? Disk.Scan(root) : null;
            Require(shell!=null || tree==null);
            var folders=Parents(next.Files.Keys);
            if (tree!=null) {
              Require(!tree.Files.ContainsKey(catalog.Other+".exe"));
              // A folder with nothing but the person's own files is not an installation.
              if (Managed(tree)) prior=Identify(root,tree,version);
              foreach(string name in new[]{catalog.App,Catalog.Host,Catalog.Recovery})
                if (prior!=null && tree.Files.ContainsKey(name)) Disk.Probe(root+"\\"+name);
            }
            var extras=tree==null ? new List<string>() : Extras(tree,prior,next.Files.Keys,folders);
            meter(Checking,20);
            Disk.Folder(stage);
            Disk.Create(stage+"\\"+Marker).Dispose();
            foreach(string folder in folders.Union(Parents(extras),StringComparer.OrdinalIgnoreCase).OrderBy(x=>x.Length))
              Disk.Folder(stage+"\\"+folder);
            meter(Copying,40);
            payload.Extract(stage,name=>next.Files[name],threads,done=>meter(Copying,40+(int)(880*done/Math.Max(1,payload.Total))));
            using(var source=new FileStream(uninstaller,FileMode.Open,FileAccess.Read,FileShare.Read))
            using(var target=Disk.Create(stage+"\\"+Catalog.Recovery)) {
              source.CopyTo(target);
              // From here the new version survives a power cut.
              target.Flush(true);
            }
            Require(Disk.Hash(stage+"\\"+Catalog.Recovery)==recovery);
            // A scanner can remove a file after it was written. Count again.
            var written=Disk.Scan(stage);
            Require(written.Files.Count==next.Files.Count+2 &&
              payload.Items.All(item=>written.Files.ContainsKey(item.Name) && written.Files[item.Name].Size==item.Size));
            Require(Disk.Delete(stage+"\\"+Marker));
            boundary("unpacked");
            meter(Saving,940);
            if (tree!=null) { Move(pins,root,old,Patience); replaced=true; }
            boundary("reserved");
            Move(pins,stage,root,Patience);
            foreach(string name in extras) Move(pins,old+"\\"+name,root+"\\"+name,0);
            boundary("moved");
            if (shell!=null) shell.Publish(pins,catalog,root,version);
            boundary("published");
          });
        }
      } catch {
        Discard(stage);
        throw;
      }
      meter(Cleaning,960);
      if (replaced) { boundary("committed"); Sweep(old,prior,false); }
      meter(Cleaning,1000);
    }

    // uninstaller is the running copy. The installed one must be the same.
    internal void Remove(string uninstaller) {
      var current=catalog.Current;
      string recovery=Disk.Hash(uninstaller);
      current.Uninstaller=recovery;
      string old=Private()+"~";
      meter(Checking,0);
      using(var above=new Pins(null)) {
        above.Folder(parent);
        Transact(pins=>{
          bool owned=shell.Owns(pins,catalog,root);
          var tree=Disk.Scan(root);
          Require(!tree.Files.ContainsKey(catalog.Other+".exe") && tree.Files.ContainsKey(Catalog.Recovery) &&
            Disk.Hash(root+"\\"+Catalog.Recovery)==recovery);
          foreach(string name in new[]{catalog.App,Catalog.Asar})
            Require(!tree.Files.ContainsKey(name) || Disk.Hash(root+"\\"+name)==current.Files[name]);
          foreach(string name in new[]{catalog.App,Catalog.Host,Catalog.Recovery})
            if (tree.Files.ContainsKey(name)) Disk.Probe(root+"\\"+name);
          var none=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
          var extras=Extras(tree,current,none,none);
          extras.RemoveAll(name=>String.Equals(name,Catalog.Diagnostic,StringComparison.OrdinalIgnoreCase));
          meter(Saving,100);
          Move(pins,root,old,Patience);
          boundary("reserved");
          if (extras.Count>0) {
            Folder(pins,root);
            foreach(string folder in Parents(extras).OrderBy(x=>x.Length)) Folder(pins,root+"\\"+folder);
            foreach(string name in extras) Move(pins,old+"\\"+name,root+"\\"+name,0);
          }
          boundary("moved");
          if (owned) shell.Withdraw(pins,catalog,root);
          boundary("published");
        });
      }
      meter(Cleaning,200);
      boundary("committed");
      Sweep(old,current,true);
      meter(Cleaning,1000);
    }

    // Delete what a release put into a folder that is already out of use.
    // Setup creates the uninstaller last, so a file that changed after that may
    // have been edited and needs its digest checked. Edited files are kept.
    void Sweep(string folder,Release release,bool removal) {
      try {
        var tree=Disk.Scan(folder);
        Entry last;
        long stamp=tree.Files.TryGetValue(Catalog.Recovery,out last) &&
          Disk.Hash(folder+"\\"+Catalog.Recovery)==release.Uninstaller ? Math.Min(last.Created,last.Changed) : 0;
        int edited=0;
        Action<string> retire=name=>{
          string digest,path=folder+"\\"+name;
          bool ours=release.Files.TryGetValue(name,out digest);
          if (String.Equals(name,Catalog.Recovery,StringComparison.OrdinalIgnoreCase)) { ours=true; digest=release.Uninstaller; }
          try {
            if (ours ? tree.Files[name].Changed<=stamp || Disk.Hash(path)==digest :
              removal && String.Equals(name,Catalog.Diagnostic,StringComparison.OrdinalIgnoreCase)) Disk.Delete(path);
            else Interlocked.Increment(ref edited);
          } catch(Win32Exception) {}
        };
        // The identifying files go last, so that an interrupted sweep can resume.
        var core=new[]{Catalog.Asar,catalog.App,Catalog.Recovery};
        int done=0,from=removal?200:960,span=(1000-from)*9/10;
        Parallel.ForEach(tree.Files.Keys.Where(name=>!core.Contains(name,StringComparer.OrdinalIgnoreCase)),
          new ParallelOptions { MaxDegreeOfParallelism=threads },name=>{
            retire(name);
            int count=Interlocked.Increment(ref done);
            if (count%64==0) meter(Cleaning,from+(int)((long)span*count/tree.Files.Count));
          });
        foreach(string name in core) if (tree.Files.ContainsKey(name)) retire(name);
        var folders=tree.Folders.Where(pair=>!pair.Value.Link).Select(pair=>pair.Key).OrderByDescending(x=>x.Length).ToList();
        foreach(string name in folders) Disk.DeleteFolder(folder+"\\"+name);
        if (Disk.DeleteFolder(folder) || edited==0) return;
        // Give edited files a name a person can recognize.
        string kept=Beside(catalog.Edition+" (kept files "+release.Version+")");
        for(int i=2;i<100 && InstallFile.Present(kept);i++) kept=Beside(catalog.Edition+" (kept files "+release.Version+" "+i+")");
        Disk.Move(folder,kept,null,1000);
      } catch(Exception) {
        // The installation is already committed. A later setup finishes this.
      }
    }

    // A private folder this process, or an interrupted setup, created.
    void Discard(string folder) {
      try {
        if (!InstallFile.Present(folder)) return;
        var tree=Disk.Scan(folder);
        Parallel.ForEach(tree.Files.Keys.Where(name=>name!=Marker),new ParallelOptions { MaxDegreeOfParallelism=threads },name=>Disk.Delete(folder+"\\"+name));
        foreach(string name in tree.Folders.Keys.OrderByDescending(x=>x.Length)) Disk.DeleteFolder(folder+"\\"+name);
        Disk.Delete(folder+"\\"+Marker);
        Disk.DeleteFolder(folder);
      } catch(Exception) {}
    }
    void Leftovers() {
      var pattern=new Regex(catalog.Employee ? @"\AM[0-9A-F]{8}~?\z" : @"\AP[0-9A-F]{8}~?\z");
      foreach(var item in new DirectoryInfo(parent).GetDirectories()) {
        if (!pattern.IsMatch(item.Name) || (item.Attributes&FileAttributes.ReparsePoint)!=0) continue;
        string folder=Beside(item.Name);
        try {
          if (InstallFile.Present(folder+"\\"+Marker)) { Discard(folder); continue; }
          var release=Identify(folder,Disk.Scan(folder),null);
          // Cut off between the two renames: the old version goes back first.
          if (item.Name.EndsWith("~") && !InstallFile.Present(root)) Disk.Move(folder,root,null,Patience);
          else Sweep(folder,release,false);
        } catch(Exception) {}
      }
    }
  }
}
