// Standalone fixture. Compile with InstallFile, InstallCatalog and
// InstallExchange only. No user folders, shell COM, registry or installers.
using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;
using System.ComponentModel;
using System.Collections.Generic;
using AgSetup;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;

class ExchangeFixture : Registration {
  static string Digest(string data) {
    using(var sha=SHA256.Create()) return InstallFile.Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(data)));
  }
  string version;
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CreateHardLinkW(string path,string previous,IntPtr reserved);
  static int samples;
  string fault;
  bool reached;

  public string Inspect(Pins p,Catalog c,string r) {
    if(fault=="different registration" || fault=="different shortcut")throw new InvalidDataException();
    return version;
  }
  public void Publish(Pins p,Catalog c,string r,string old) {
    if (version!=null && version!=old) throw new Exception("registration mismatch");
    string link=Path.Combine(r,"fixture-link");
    if (p.Exists(link)) {
      Check(p.File(link).Hash()==Digest("\u0001\u0002\u0003"));
      return;
    }
    var file=p.File(link,false,true);
    file.Write(new byte[]{1,2,3});
  }
  static void Check(bool ok) { if (!ok) throw new Exception("unexpected file state"); }
  static void Put(string root,string name,string bytes) {
    var file=Path.Combine(root,name);
    Directory.CreateDirectory(Path.GetDirectoryName(file));
    File.WriteAllText(file,bytes);
  }
  static void Sample(bool employee,string type,string fault) {
    string work=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"case"+(++samples));
    Check(!Directory.Exists(work));
    var catalog=new Catalog(employee);
    var current=new Release("0.8.2") { Uninstaller=Digest("recovery") };
    bool recoveryOnly=type=="recovery",same=type=="same" || recoveryOnly,legacy=type=="legacy";
    if(recoveryOnly)catalog.Folders.AddRange(new[]{"new",@"new\folder","resources"});
    var old=new Release(same?"0.8.2":legacy?"0.7.1":"0.8.0"){Uninstaller=Digest(type=="same"?"recovery":"old recovery")};
    catalog.Releases.Add(current);catalog.Releases.Add(old);
    var registration=new ExchangeFixture {version=type=="residue"?null:old.Version,fault=fault};
    var engine=new Exchange(catalog,work,registration);
    string root=Path.Combine(work,catalog.Edition),stage=Path.Combine(work,employee?"M12345678":"P12345678");
    var previous=new Dictionary<string,string>();
    var next=new Dictionary<string,string>();
    foreach(string name in new[]{catalog.App,Catalog.Asar,@"resources\keep",@"new\folder\data",Catalog.Recovery}) {
      string data=name==Catalog.Recovery?"recovery":"v2 "+name;
      if(name!=Catalog.Recovery)current.Files.Add(name,Digest(data));
      next.Add(name,data);
      Put(stage,name,fault=="hash" && name==Catalog.Asar?"bad":data);
      if(!same&&name.StartsWith("new"))continue;
      string prior=same||name.EndsWith("keep")?data:"old "+data;
      if(recoveryOnly && name==Catalog.Recovery)prior="old recovery";
      if(name!=Catalog.Recovery)old.Files.Add(name,Digest(prior));
      if(type=="repair"&&name==Catalog.Asar)continue;
      if(fault=="unknown" && name==Catalog.Asar)prior="foreign";
      previous.Add(name,prior);
    }
    if(!same) {
      old.Files.Add("stale",Digest("stale"));
      previous.Add("stale","stale");
    }
    if (fault=="bad recovery") previous[Catalog.Recovery]="foreign recovery";
    if (fault=="peer") previous.Add(catalog.Other+".exe","peer");
    if (fault=="collision") previous.Add(@"new\folder\data","personal");
    foreach(var f in previous)Put(root,f.Key,f.Value);
    Put(root,@"resources\personal","profile");
    Put(work,catalog.Other+@"\account","account");
    if(fault=="linked") Check(CreateHardLinkW(Path.Combine(work,"second"),Path.Combine(root,"stale"),IntPtr.Zero));
    if(fault=="read only") File.SetAttributes(Path.Combine(root,"stale"),FileAttributes.ReadOnly);
    var held=fault=="duplicate lock"?File.OpenRead(Path.Combine(stage,@"resources\keep")):
      fault=="lock"||fault=="app"?File.Open(Path.Combine(root,fault=="lock"?Catalog.Asar:catalog.App),FileMode.Open,FileAccess.Read,FileShare.None):null;
    bool ok=false;
    try {
      if(recoveryOnly)current.Uninstaller="current";
      engine.Run(null,current.Uninstaller,_=>{throw new Exception("preflight writes");});
      if(recoveryOnly)current.Uninstaller=Digest("recovery");
      int lastPhase=0,lastCount=0,moves=0;
      engine.Run(stage,current.Uninstaller,at=>{
        if (fault==at) {registration.reached=true; throw new InvalidDataException("injected");}
        if(at=="moved")moves++;
      },(phase,count)=>{
        Check(phase>=lastPhase && phase<=lastPhase+1 && count>=lastCount);
        lastPhase=phase;
        lastCount=count;
      });
      Check(lastPhase==4);
      if(recoveryOnly)Check(moves==1 && lastCount==4*(current.Files.Count+1)+3*catalog.Folders.Count+1);
      ok=true;
    } catch (Exception e) {
      if(fault=="" || !(e is InvalidDataException || e is Win32Exception || e is IOException))throw;
    } finally { if (held!=null)held.Dispose(); }
    if (new[]{"validated","reserved","moved","published"}.Contains(fault)) Check(registration.reached);
    Check(ok==(fault==""));
    if (!ok) foreach(var f in next) Check(File.Exists(Path.Combine(stage,f.Key)));
    foreach(var f in ok?next:previous) Check(File.ReadAllText(Path.Combine(root,f.Key))==f.Value);
    Check(File.Exists(Path.Combine(root,"fixture-link"))==ok);
    if(ok) Check(!File.Exists(Path.Combine(root,"stale")) && !Directory.Exists(stage));
    else if(fault!="collision") Check(!File.Exists(Path.Combine(root,@"new\folder\data")));
    Check(File.ReadAllText(Path.Combine(root,@"resources\personal"))=="profile");
    Check(File.ReadAllText(Path.Combine(work,catalog.Other+@"\account"))=="account");
    Console.WriteLine((employee?"managed ":"personal ")+type+" "+(fault==""?"success":"preserved "+fault));
  }
  // With /resource:<ag-replace.gz>,inventory use the measured release
  // names and directory depths, but never any installed or published bytes.
  static void Inventory(int limit,bool resume) {
    var measured=Catalog.Read();
    var r=measured.Releases[measured.Releases.Count-1];
    Check(r.Files.Count==24218 && r.Version=="0.8.0");
    Check(r.Files[Catalog.Asar]==(measured.Employee?
      "082c5eb01bd01b162f57d7bf2cb8af998dbd27317ce0b0fa76c4326ca3cac5d5":
      "1a0836c9ce4b10a641fc894ab8d9537aadeaa77ae4de5839ba330c3d4a6f42b7"));
    Console.WriteLine("measured "+r.Files.Count+" "+r.Files[measured.App]+" recovery "+r.Uninstaller);
    var clock=Stopwatch.StartNew();
    string baseDir=AppDomain.CurrentDomain.BaseDirectory;
    string work=Path.Combine(baseDir,new string('T',65-baseDir.Length-measured.Edition.Length));
    var c=new Catalog(measured.Employee);
    string root=Path.Combine(work,c.Edition),stage=Path.Combine(work,(c.Employee?"M":"P")+"12345678");
    Check(root.Length==66 && Directory.Exists(work)==resume);
    var old=new Release("0.8.0"){Uninstaller=Digest("old")};
    var current=new Release("0.8.0"){Uninstaller=Digest("new")};
    c.Releases.Add(current);
    c.Releases.Add(old);
    var folders=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    string shared=Digest("x");
    foreach(string name in new[]{c.App,Catalog.Asar}.Concat(r.Files.Keys).Distinct().Take(limit)) {
      if(clock.ElapsedMilliseconds>48000)throw new TimeoutException("synthetic preparation");
      string path=Path.GetDirectoryName(name);
      while(!String.IsNullOrEmpty(path)&&folders.Add(path))path=Path.GetDirectoryName(path);
      bool change=name==Catalog.Asar||name==c.App;
      old.Files.Add(name,change?Digest("old"):shared);
      current.Files.Add(name,change?Digest("new"):shared);
    }
    foreach(var folder in folders.OrderBy(x=>x.Length)) {
      if(clock.ElapsedMilliseconds>48000)throw new TimeoutException("synthetic folders");
      if(!resume) {
        Directory.CreateDirectory(Path.Combine(root,folder));
        Directory.CreateDirectory(Path.Combine(stage,folder));
      }
      c.Folders.Add(folder);
    }
    foreach(var name in old.Files.Keys) {
      if(clock.ElapsedMilliseconds>48000)throw new TimeoutException("synthetic files");
      string a=old.Files[name]==shared?"x":"old",b=current.Files[name]==shared?"x":"new";
      if(resume) {
        Check(File.ReadAllText(Path.Combine(root,name))==a && File.ReadAllText(Path.Combine(stage,name))==b);
      } else {
        File.WriteAllText(Path.Combine(root,name),a);
        File.WriteAllText(Path.Combine(stage,name),b);
      }
    }
    if(resume) {
      Check(File.ReadAllText(Path.Combine(root,Catalog.Recovery))=="old" &&
            File.ReadAllText(Path.Combine(stage,Catalog.Recovery))=="new" &&
            File.ReadAllText(Path.Combine(root,@"resources\notes.txt"))=="personal" &&
            !File.Exists(Path.Combine(root,"fixture-link")));
      Console.WriteLine("PASS uncommitted prior run: both inventories, recovery pair, personal file and absent link");
    } else {
      Put(root,Catalog.Recovery,"old");
      Put(stage,Catalog.Recovery,"new");
      Put(root,@"resources\notes.txt","personal");
    }
    var e=new Exchange(c,work,new ExchangeFixture {version=old.Version});
    Console.WriteLine("prepared "+current.Files.Count+" files "+folders.Count+" folders x2 root "+root.Length+" ms "+clock.ElapsedMilliseconds);
    e.Run(null,null,_=>{throw new Exception("preflight writes");});
    e.Run(stage,current.Uninstaller,at=>{
      if (at=="validated"||at=="published") Console.WriteLine(at+" ms "+clock.ElapsedMilliseconds);
      if (at!="collected" && clock.ElapsedMilliseconds>120000) throw new TimeoutException("synthetic transaction");
    });
    Check(!Directory.Exists(stage) && File.ReadAllText(Path.Combine(root,c.App))=="new" &&
      File.ReadAllText(Path.Combine(root,Catalog.Asar))=="new" && File.ReadAllText(Path.Combine(root,Catalog.Recovery))=="new" &&
      File.ReadAllText(Path.Combine(root,@"resources\notes.txt"))=="personal");
    Console.WriteLine("PASS inventory "+current.Files.Count+" ms "+clock.ElapsedMilliseconds);
  }
  static void Interrupted(bool retry) {
    string work=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"interrupted");
    var c=new Catalog(false);
    var v=new Release("0.8.0"){Uninstaller=Digest("next")};
    var old=new Release("0.8.0"){Uninstaller=Digest("before")};
    c.Releases.Add(v);c.Releases.Add(old);
    string root=Path.Combine(work,c.Edition), stage=Path.Combine(work,"P0000ABCD");
    Check(Directory.Exists(work)==retry);
    foreach(string name in new[]{c.App,Catalog.Asar,Catalog.Recovery}) {
      if(name!=Catalog.Recovery) { v.Files.Add(name,Digest("next"));old.Files.Add(name,Digest("before")); }
      if(!retry) { Put(root,name,"before");Put(stage,name,"next"); }
      Check(File.ReadAllText(Path.Combine(root,name))=="before" && File.ReadAllText(Path.Combine(stage,name))=="next");
    }
    Check(!File.Exists(Path.Combine(root,"fixture-link")));
    var e=new Exchange(c,work,new ExchangeFixture {version="0.8.0"});
    e.Run(stage,v.Uninstaller,at=>{
      if (!retry && at=="published") {
        Console.WriteLine("interrupting before commit");
        Environment.Exit(17);
      }
    });
    Check(retry && File.ReadAllText(Path.Combine(root,c.App))=="next" && !Directory.Exists(stage));
    Console.WriteLine("PASS kernel rollback after process exit and retry");
  }
  static void Cleanup(bool resume) {
    string work=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"cleanup");
    Check(Directory.Exists(work)==resume);
    var c=new Catalog(false);
    var current=new Release("0.8.0"){Uninstaller=Digest("new")};
    var before=new Release("0.8.0"){Uninstaller=Digest("old")};
    c.Releases.Add(current);c.Releases.Add(before);
    string root=Path.Combine(work,c.Edition),abandoned=Path.Combine(work,"P12345678");
    string stage=resume?Path.Combine(work,"P00000001"):abandoned;
    if(!resume) {
      Put(root,@"resources\notes","user");
      Put(stage,@"resources\foreign","untouched");
    }
    foreach(string name in new[]{c.App,Catalog.Asar,"first","second",Catalog.Recovery}) {
      bool duplicate=name=="first"||name=="second";
      string data=duplicate?"new":"old";
      if(name!=Catalog.Recovery){ current.Files.Add(name,Digest("new"));before.Files.Add(name,Digest(data)); }
      if(!resume)Put(root,name,data);
      else Check(File.ReadAllText(Path.Combine(root,name))=="new");
      Put(stage,name,"new");
    }
    if(resume) Check(File.Exists(Path.Combine(root,"fixture-link")));
    var e=new Exchange(c,work,new ExchangeFixture {version="0.8.0"});
    using(var locked=File.Open(Path.Combine(abandoned,@"resources\foreign"),FileMode.Open,FileAccess.Read,FileShare.None)) {
      e.Run(stage,current.Uninstaller,at=>{
        if (!resume && at=="collected") {
          Console.WriteLine("interrupting duplicate cleanup after commit");
          Environment.Exit(19);
        }
      });
    }
    Check(resume && !Directory.Exists(stage) && File.ReadAllText(Path.Combine(root,@"resources\notes"))=="user" &&
      File.ReadAllText(Path.Combine(abandoned,@"resources\foreign"))=="untouched" &&
      File.ReadAllText(Path.Combine(root,Catalog.Recovery))=="new");
    Console.WriteLine("PASS interrupted cleanup, retained unrelated locked file and successful same-version retry");
  }
  static void Main(string[] args) {
    try { Run(args); }
    catch(Exception e) { Console.WriteLine(e);Environment.ExitCode=1; }
  }
  static void Run(string[] args) {
    if(args.Length==1 && args[0]=="catalog") {
      var c=Catalog.Read(); var r=c.Releases[c.Releases.Count-1];
      Check(c.Current.Version=="0.8.2" && r.Version=="0.8.0" && r.Files.Count==24218);
      Check(r.Files[Catalog.Asar]==(c.Employee?"082c5eb01bd01b162f57d7bf2cb8af998dbd27317ce0b0fa76c4326ca3cac5d5":"1a0836c9ce4b10a641fc894ab8d9537aadeaa77ae4de5839ba330c3d4a6f42b7"));
      Console.WriteLine("PASS catalog "+c.Edition+" releases "+c.Releases.Count+" predecessor "+r.Files.Count+" "+r.Uninstaller); return;
    }
    if(args.Length==1 && (args[0]=="cleanup" || args[0]=="recover")) { Cleanup(args[0]=="recover");return; }
    if(args.Length==1 && (args[0]=="interrupt" || args[0]=="retry")) { Interrupted(args[0]=="retry");return; }
    if(args.Length==1) { Inventory(args[0]=="resume"?24218:Int32.Parse(args[0]),args[0]=="resume");return; }
    foreach(bool employee in new[]{false,true}) {
      Sample(employee,"same","");
      Sample(employee,"recovery","");
      Sample(employee,"repair","");
      Sample(employee,"residue","");
      if(!employee) Sample(false,"legacy","");
      foreach(string fault in new[]{"","app","lock","duplicate lock","unknown","hash","peer","collision","linked","read only","bad recovery","different registration","different shortcut","validated","reserved","moved","published"})
        Sample(employee,"upgrade",fault);
    }
    Console.WriteLine("PASS "+samples);
  }
}
