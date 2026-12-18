using System;
using System.IO;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace AgSetup {
  // Share one kernel transaction across file publication, the Start Menu
  // link and HKCU. Closing the last uncommitted transaction handle (including
  // process termination) rolls back. Fail closed on unsupported volumes.
  internal sealed class RollbackFailure : IOException {}
  internal sealed class Exchange {
    [DllImport("KtmW32",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern SafeFileHandle CreateTransaction(IntPtr attr,IntPtr id,uint flags,uint level,uint options,uint timeout,string name);
    [DllImport("KtmW32",SetLastError=true)]
    static extern bool CommitTransaction(SafeFileHandle tx);
    [DllImport("KtmW32",SetLastError=true)]
    static extern bool RollbackTransaction(SafeFileHandle tx);

    readonly Catalog catalog;
    readonly string root;
    readonly Registration shell;
    internal Exchange(Catalog catalog,string programs,Registration shell) {
      this.catalog=catalog;
      this.shell=shell;
      root=Path.Combine(programs,catalog.Edition);
    }
    sealed class Change {
      internal string Name;
      internal InstallFile Old,Next;
      internal bool Unchanged;
    }
    static void Win(bool valid) {
      if (!valid) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    static InstallFile TryFile(Pins pins,string path,bool probeWrite=false) {
      if (!pins.Exists(path)) return null;
      return pins.File(path,false,false,probeWrite);
    }
    Release Identify(Pins pins,string version,Dictionary<string,InstallFile> core) {
      InstallFile.Require(!pins.Exists(Path.Combine(root,catalog.Other+".exe")));
      var known=new Dictionary<string,string>();
      foreach(string name in new[]{catalog.App,Catalog.Asar,Catalog.Recovery}) {
        var item=TryFile(pins,Path.Combine(root,name),name==catalog.App);
        core.Add(name,item);
        if (item!=null) known.Add(name,item.Hash());
      }
      // The primary executable and the ASAR are independent evidence. Missing
      // one requires a matching shell registration AND a known uninstaller.
      InstallFile.Require(known.ContainsKey(catalog.App) || known.ContainsKey(Catalog.Asar));
      InstallFile.Require((known.ContainsKey(catalog.App) && known.ContainsKey(Catalog.Asar)) ||
        (version!=null && known.ContainsKey(Catalog.Recovery)));
      foreach(var release in catalog.Releases) {
        if (version!=null && release.Version!=version) continue;
        bool ok=true;
        foreach(var pair in known) {
          string expected=pair.Key==Catalog.Recovery ? release.Uninstaller : release.Files[pair.Key];
          // Initial, read-only eligibility does not extract the current
          // NSIS recovery block from the end of the solid archive. Its
          // digest is mandatory and pinned on the publication pass.
          if (pair.Key==Catalog.Recovery && expected=="current") continue;
          if (expected!=pair.Value) ok=false;
        }
        if (ok) return release;
      }
      throw new InvalidDataException("Unrecognized installation");
    }
    internal void Run(string stage,string recovery,Action<string> boundary,Action<int,int> meter=null) {
      // Progress is advisory. Count verified folder pairs, verified old/new
      // names, final handle checks and the disposition of every staged node.
      int work=0,moved=0;
      using (var cleanup=new StageCleanup())
      using (var tx=CreateTransaction(IntPtr.Zero,IntPtr.Zero,0,0,0,600000,"AG Desktop")) {
        Win(!tx.IsInvalid);
        bool commit=false;
        try {
          using (var pins=new Pins(tx)) {
            pins.Folder(root);
            var core=new Dictionary<string,InstallFile>(StringComparer.OrdinalIgnoreCase);
            string version=shell.Inspect(pins,catalog,root);
            Release prior=Identify(pins,version,core);
            if (stage==null) return;
            InstallFile.Require(Path.GetDirectoryName(stage)==Path.GetDirectoryName(root) &&
              stage.Length<=root.Length && Path.GetFileName(stage).StartsWith(catalog.Employee?"M":"P",StringComparison.Ordinal));
            InstallFile.Require(recovery==catalog.Current.Uninstaller && recovery!="current");
            pins.Stage(stage,cleanup);
            if (meter!=null) meter(1,work);
            foreach(string folder in catalog.Folders) {
              pins.Folder(Path.Combine(stage,folder));
              pins.Folder(Path.Combine(root,folder),true);
              work+=2;
              if (meter!=null) meter(1,work);
            }
            var plan=new List<Change>();
            var names=new HashSet<string>(prior.Files.Keys,StringComparer.OrdinalIgnoreCase);
            names.UnionWith(catalog.Current.Files.Keys);
            names.Add(Catalog.Recovery);
            foreach(string name in names) {
              string dest=Path.Combine(root,name), incoming=Path.Combine(stage,name);
              string oldHash,newHash;
              prior.Files.TryGetValue(name,out oldHash);
              catalog.Current.Files.TryGetValue(name,out newHash);
              if (name==Catalog.Recovery) { oldHash=prior.Uninstaller; newHash=recovery; }
              InstallFile old,next=null;
              if (!core.TryGetValue(name,out old)) {
                old=TryFile(pins,dest);
                if (old!=null) InstallFile.Require(oldHash!=null && old.Hash()==oldHash);
              }
              if (newHash!=null) {
                next=old!=null && oldHash==newHash ? pins.Duplicate(incoming) : pins.File(incoming);
                InstallFile.Require(next.Hash()==newHash);
                pins.Folder(Path.GetDirectoryName(dest),true);
                work+=2;
                if (meter!=null) meter(1,work);
              }
              plan.Add(new Change { Name=dest,Old=old,Next=next,Unchanged=old!=null && oldHash==newHash });
            }
            boundary("validated");
            if (meter!=null) meter(2,work);
            foreach(var item in plan) {
              if (item.Unchanged) {
                // Preserve the original file ID and ACL for unchanged data.
                item.Next=item.Old;
                continue;
              }
              if (item.Old!=null) {
                // The deletion and no-replace rename are visible only in
                // this transaction. No uninstall, tree deletion or log replay.
                item.Old.Retire();
                item.Old.Dispose();
              }
              boundary("reserved");
              if (item.Next!=null) { item.Next.Move(item.Name); moved++; }
              boundary("moved");
            }
            foreach(var item in plan) {
              if (item.Next!=null) {
                item.Next.Check();
                work++;
                if (meter!=null) meter(2,work);
              } else InstallFile.Require(!pins.Exists(item.Name));
            }
            InstallFile.Require(!pins.Exists(Path.Combine(root,catalog.Other+".exe")));
            shell.Publish(pins,catalog,root,prior.Version);
            boundary("published");
            if (meter!=null) meter(3,work);
          }
          Win(CommitTransaction(tx));
          commit=true;
          // A moved file ceases to be staged only after CommitTransaction.
          // For duplicates and the stage directories count handle release,
          // including safe retention of a newly occupied directory.
          work+=moved;
          if (meter!=null) meter(4,work);
          cleanup.Collect(at=>{
            boundary(at);
            work++;
            if (meter!=null) meter(4,work);
          });
        } finally {
          if (!commit && !RollbackTransaction(tx)) throw new RollbackFailure();
        }
      }
    }
  }
  internal interface Registration {
    string Inspect(Pins pins,Catalog catalog,string root);
    void Publish(Pins pins,Catalog catalog,string root,string oldVersion);
  }
}
