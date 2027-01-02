// Drives the setup engine against small invented releases. Folders, the Start
// menu and the registry hive all belong to one test run. The real program
// folder, menu and uninstall records are never opened.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using AgSetup;
using Microsoft.Win32;

static class EngineFixture {
  const string Hive=@"Software\AG Desktop Tests\";
  static string Home=AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
  // kernel: one Windows transaction. steps: undo each step, as on a computer
  // where transactions do not work.
  static bool steps;
  static bool[] editions={false,true};
  static readonly byte[] Large=Noise(2600000);
  static int passed;

  static byte[] Noise(int length) {
    var bytes=new byte[length];
    new Random(7).NextBytes(bytes);
    return bytes;
  }
  static string Sha(byte[] bytes) { using(var sha=SHA256.Create()) return InstallFile.Hex(sha.ComputeHash(bytes)); }
  static void Check(bool ok,string what) { if (!ok) throw new Exception("FAILED: "+what); }

  sealed class Records : Registration {
    readonly WindowsShell shell;
    internal Records(Machine m) { shell=new WindowsShell(m.Menu,m.Hive); }
    public bool Transacts(Microsoft.Win32.SafeHandles.SafeFileHandle tx) { return !steps && shell.Transacts(tx); }
    public string Inspect(Pins pins,Catalog c,string root) { Check((pins.Tx==null)==steps,"mode"); return shell.Inspect(pins,c,root); }
    public void Publish(Pins pins,Catalog c,string root,string old) { shell.Publish(pins,c,root,old); }
    public bool Owns(Pins pins,Catalog c,string root) { Check((pins.Tx==null)==steps,"mode"); return shell.Owns(pins,c,root); }
    public void Withdraw(Pins pins,Catalog c,string root) { shell.Withdraw(pins,c,root); }
  }

  // One machine: a programs folder, a Start menu and a registry hive.
  sealed class Machine {
    internal readonly string Name,Programs,Menu,Hive;
    internal readonly bool Employee;
    internal Catalog Catalog { get { return new Catalog(Employee); } }
    internal string Root { get { return Path.Combine(Programs,Catalog.Edition); } }
    internal Machine(string name,bool employee) {
      Name=name;
      Employee=employee;
      Programs=Path.Combine(Home,name);
      Menu=Path.Combine(Programs,"menu");
      Hive=EngineFixture.Hive+Process.GetCurrentProcess().Id+"-"+name+"\\";
      Directory.CreateDirectory(Menu);
    }
    internal Machine(string name,bool employee,string hive) {
      Name=name;
      Employee=employee;
      Hive=hive;
      Programs=Path.Combine(Home,name);
      Menu=Path.Combine(Programs,"menu");
    }
    internal Machine Peer() { return new Machine(Name,!Employee,Hive); }
    internal string At(string name) { return Path.Combine(Root,name); }
    internal void Put(string name,string text) {
      Directory.CreateDirectory(Path.GetDirectoryName(At(name)));
      File.WriteAllText(At(name),text);
    }
    internal string Link { get { return Path.Combine(Menu,Catalog.Edition+".lnk"); } }

    // Everything a person could notice: names, contents, links and records.
    internal string State() {
      var text=new StringBuilder();
      foreach(string path in Directory.GetFileSystemEntries(Programs,"*",SearchOption.AllDirectories).OrderBy(x=>x,StringComparer.OrdinalIgnoreCase))
        text.Append(path.Substring(Programs.Length)).Append('\t').Append(Directory.Exists(path)?"folder":Sha(File.ReadAllBytes(path))).Append('\n');
      Record(text,Hive.TrimEnd('\\'));
      return text.ToString();
    }
    static void Record(StringBuilder text,string name) {
      using(var key=Registry.CurrentUser.OpenSubKey(name)) {
        if (key==null) return;
        foreach(string value in key.GetValueNames().OrderBy(x=>x)) text.Append(name+"\\"+value+"="+key.GetValue(value)+"\n");
        foreach(string sub in key.GetSubKeyNames().OrderBy(x=>x)) Record(text,name+"\\"+sub);
      }
    }
    internal string Registered(string value) {
      using(var key=Registry.CurrentUser.OpenSubKey(Hive+Catalog.Key)) return key==null ? null : Convert.ToString(key.GetValue(value));
    }
  }

  // The contents of an invented release. Names follow the real layout.
  static Dictionary<string,byte[]> Files(Machine m,string version) {
    var files=new Dictionary<string,byte[]>();
    foreach(string name in new[]{m.Catalog.App,Catalog.Asar,Catalog.Host,@"resources\runtime\a\b\c\deep.js"}) files.Add(name,Encoding.UTF8.GetBytes(version+" "+name));
    files.Add(@"locales\same.pak",Encoding.UTF8.GetBytes("same"));
    files.Add(@"resources\empty",new byte[0]);
    files.Add(@"resources\large.bin",Large);
    files.Add(Catalog.Diagnostic.Replace(".log",".exe"),Encoding.UTF8.GetBytes("helper"));
    if (version!="0.10.0") files.Add(@"resources\runtime\gone\old.js",Encoding.UTF8.GetBytes("old"));
    if (version=="0.10.0") files.Add(@"resources\new\file.js",Encoding.UTF8.GetBytes("new"));
    return files;
  }
  static byte[] Uninstaller(Machine m,string version) { return Encoding.UTF8.GetBytes("uninstaller "+version+" "+m.Employee); }
  static Release Describe(Machine m,string version) {
    var release=new Release(version) { Uninstaller=Sha(Uninstaller(m,version)) };
    foreach(var file in Files(m,version)) release.Files.Add(file.Key,Sha(file.Value));
    return release;
  }
  static Catalog Known(Machine m,string version) {
    var catalog=m.Catalog;
    foreach(string item in new[]{"0.10.0","0.9.0","0.8.0"}.Concat(m.Employee?new string[0]:new[]{"0.7.1"}))
      if (new Version(item)<=new Version(version)) catalog.Releases.Add(Describe(m,item));
    return catalog;
  }
  // Build the release once and reuse it for every case.
  static string Kit(Machine m,string version) {
    string kit=Path.Combine(Home,"kit-"+(m.Employee?"m":"p")+version);
    if (Directory.Exists(kit)) return kit;
    string source=Path.Combine(kit,"source");
    foreach(var file in Files(m,version)) {
      string path=Path.Combine(source,file.Key);
      Directory.CreateDirectory(Path.GetDirectoryName(path));
      File.WriteAllBytes(path,file.Value);
      File.SetLastWriteTimeUtc(path,new DateTime(2026,5,4,3,2,1,DateTimeKind.Utc));
    }
    File.WriteAllLines(Path.Combine(kit,"names.txt"),Files(m,version).Keys.ToArray());
    PackPayload.Main(new[]{source,Path.Combine(kit,"names.txt"),Path.Combine(kit,"payload.bin"),"2","1"});
    File.WriteAllBytes(Path.Combine(kit,Catalog.Recovery),Uninstaller(m,version));
    return kit;
  }
  static void Install(Machine m,string version,Action<string> boundary=null,string root=null,bool trial=false,string kit=null,Catalog catalog=null) {
    kit=kit ?? Kit(m,version);
    int last=0;
    var order=new object();
    using(var payload=new Payload(Path.Combine(kit,"payload.bin")))
      new Engine(catalog ?? Known(m,version),root ?? m.Root,trial ? null : new Records(m),boundary,(step,part)=>{
        lock(order) { Check(step>=1 && step<=4 && part>=0 && part<=1000,"progress range"); last=Math.Max(last,step*10000+part); }
      }).Install(payload,Path.Combine(kit,Catalog.Recovery));
    Check(last==41000,"progress reaches the end");
  }
  static void Remove(Machine m,string version,Action<string> boundary=null,string root=null) {
    new Engine(Known(m,version),root ?? m.Root,new Records(m),boundary).Remove(Path.Combine(Kit(m,version),Catalog.Recovery));
  }
  static void Installed(Machine m,string version,string root=null) {
    root=root ?? m.Root;
    foreach(var file in Files(m,version)) {
      Check(File.Exists(Path.Combine(root,file.Key)) && File.ReadAllBytes(Path.Combine(root,file.Key)).SequenceEqual(file.Value),version+" has "+file.Key);
      Check(File.GetLastWriteTimeUtc(Path.Combine(root,file.Key))==new DateTime(2026,5,4,3,2,1,DateTimeKind.Utc),"modified time of "+file.Key);
    }
    Check(File.ReadAllBytes(Path.Combine(root,Catalog.Recovery)).SequenceEqual(Uninstaller(m,version)),"uninstaller");
  }
  static void Registered(Machine m,string version) {
    Check(m.Registered("DisplayVersion")==version && m.Registered("InstallLocation")==m.Root && m.Registered("DisplayName")==m.Catalog.Display,"registration");
    Check(File.Exists(m.Link) && Opens(m.Link)==Path.Combine(m.Root,m.Catalog.App),"shortcut");
  }
  static string Opens(string link) {
    dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
    return shell.CreateShortcut(link).TargetPath;
  }
  static string[] Beside(Machine m) {
    return Directory.GetFileSystemEntries(m.Programs).Select(Path.GetFileName).Where(x=>x!="menu" && x!=m.Catalog.Edition).ToArray();
  }
  static void Clean(Machine m) { Check(Beside(m).Length==0,"nothing left beside the program: "+String.Join(", ",Beside(m))); }
  static T Throws<T>(Action work) where T:Exception {
    try { work(); } catch(T e) { return e; }
    throw new Exception("FAILED: expected "+typeof(T).Name);
  }
  static Exception Refused(Machine m,Action work) {
    string before=m.State();
    Exception error=null;
    try { work(); } catch(Exception e) { error=e; }
    Check(error!=null && !(error is RollbackFailure) && !error.Message.StartsWith("FAILED"),"refusal, not "+error);
    string after=m.State();
    Check(before==after,"nothing changed\n--- before\n"+before+"--- after\n"+after);
    return error;
  }

  sealed class Stop : Exception {}
  static Action<string> At(string point) { return at=>{ if (at==point) throw new Stop(); }; }

  static void Case(string name,Action<Machine> body) {
    foreach(bool employee in editions) {
      var m=new Machine((employee?"m-":"p-")+name.Replace(' ','-'),employee);
      try { body(m); }
      catch(Exception e) { throw new Exception(m.Name+": "+e.Message,e); }
      passed++;
    }
    Console.WriteLine("ok "+name);
  }

  static void Cases() {
    Case("fresh",m=>{
      Install(m,"0.9.0");
      Installed(m,"0.9.0");
      Registered(m,"0.9.0");
      Clean(m);
    });
    Case("upgrade",m=>{
      Install(m,"0.9.0");
      m.Put("notes.txt","mine");
      m.Put(@"resources\mine\deep\a.txt","mine");
      m.Put(@"resources\runtime\gone\extra.txt","mine");
      m.Put(Catalog.Diagnostic,"log");
      Directory.CreateDirectory(m.At(@"resources\hollow"));
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      Registered(m,"0.10.0");
      foreach(string name in new[]{"notes.txt",@"resources\mine\deep\a.txt",@"resources\runtime\gone\extra.txt"}) Check(File.ReadAllText(m.At(name))=="mine",name);
      Check(!File.Exists(m.At(@"resources\runtime\gone\old.js")),"old file is gone");
      Clean(m);
    });
    Case("same version",m=>{
      Install(m,"0.9.0");
      File.Delete(m.At(@"locales\same.pak"));
      Install(m,"0.9.0");
      Installed(m,"0.9.0");
      Registered(m,"0.9.0");
      Clean(m);
    });
    Case("repair without archive",m=>{
      Install(m,"0.9.0");
      File.Delete(m.At(Catalog.Asar));
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      Clean(m);
    });
    Case("registered but folder gone",m=>{
      Install(m,"0.9.0");
      Directory.Delete(m.Root,true);
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      Registered(m,"0.10.0");
    });
    Case("folder without registration",m=>{
      Install(m,"0.9.0");
      Registry.CurrentUser.DeleteSubKeyTree(m.Hive+m.Catalog.Key);
      File.Delete(m.Link);
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      Registered(m,"0.10.0");
    });
    Case("folder with only personal files",m=>{
      m.Put("notes.txt","mine");
      Install(m,"0.9.0");
      Installed(m,"0.9.0");
      Check(File.ReadAllText(m.At("notes.txt"))=="mine","notes");
      Clean(m);
    });
    Case("edited program file",m=>{
      Install(m,"0.9.0");
      File.WriteAllText(m.At(@"locales\same.pak"),"edited");
      File.SetLastWriteTimeUtc(m.At(@"locales\same.pak"),new DateTime(2026,5,4,3,2,1,DateTimeKind.Utc));
      File.SetAttributes(m.At(Catalog.Recovery),FileAttributes.Hidden);
      File.SetAttributes(m.At(Catalog.Recovery),FileAttributes.Normal);
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      string kept=Path.Combine(m.Programs,m.Catalog.Edition+" (kept files 0.9.0)");
      Check(Beside(m).Length==1 && Directory.GetFiles(kept,"*",SearchOption.AllDirectories).Length==1 &&
        File.ReadAllText(Path.Combine(kept,@"locales\same.pak"))=="edited","edited file is kept and named");
    });
    Case("read only file",m=>{
      Install(m,"0.9.0");
      File.SetAttributes(m.At(@"resources\runtime\gone\old.js"),FileAttributes.ReadOnly);
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      Clean(m);
    });
    Case("running program",m=>{
      string program=Path.Combine(m.Programs,"running.exe");
      File.Copy(Process.GetCurrentProcess().MainModule.FileName,program);
      foreach(var attributes in new[]{FileAttributes.Normal,FileAttributes.ReadOnly}) {
        File.SetAttributes(program,attributes);
        using(var run=Process.Start(new ProcessStartInfo(program,"wait") { UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true })) {
          Check(run.StandardOutput.ReadLine()=="ready","the program runs");
          try { Throws<Busy>(()=>Disk.Probe(program)); }
          finally { run.Kill(); run.WaitForExit(); }
        }
        Disk.Probe(program);
        Check(File.GetAttributes(program).HasFlag(FileAttributes.ReadOnly)==(attributes==FileAttributes.ReadOnly),"the attribute is kept");
      }
    });
    Case("read only program",m=>{
      Install(m,"0.9.0");
      File.SetAttributes(m.At(m.Catalog.App),FileAttributes.ReadOnly);
      using(File.Open(m.At(m.Catalog.App),FileMode.Open,FileAccess.Read,FileShare.Read))
        Check(Refused(m,()=>Install(m,"0.10.0")) is Busy,"read-only program open");
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      File.SetAttributes(m.At(m.Catalog.App),FileAttributes.ReadOnly);
      Remove(m,"0.10.0");
      Check(!Directory.Exists(m.Root),"removed");
      Clean(m);
    });
    Case("personal file with a long path",m=>{
      Install(m,"0.9.0");
      string folder="mine";
      Disk.Folder(m.At(folder));
      for(int i=0;i<6;i++) { folder+="\\"+new String((char)('a'+i),60); Disk.Folder(m.Root+"\\"+folder); }
      string name=folder+"\\note.txt";
      Disk.Create(m.Root+"\\"+name).Dispose();
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      Check(Disk.Scan(m.Root).Files.ContainsKey(name),"kept by the upgrade");
      Remove(m,"0.10.0");
      Check(Disk.Scan(m.Root).Files.Keys.SequenceEqual(new[]{name}),"only the personal file remains");
      Clean(m);
    });
    Case("linked personal folder",m=>{
      Install(m,"0.9.0");
      string outside=Path.Combine(Home,m.Name+"-outside");
      Directory.CreateDirectory(outside);
      File.WriteAllText(Path.Combine(outside,"far.txt"),"far");
      Junction(m.At("linked"),outside);
      Install(m,"0.10.0");
      Check(File.ReadAllText(m.At(@"linked\far.txt"))=="far","the link moved as a link");
      Remove(m,"0.10.0");
      Check(File.ReadAllText(Path.Combine(outside,"far.txt"))=="far" && File.Exists(m.At(@"linked\far.txt")),"the target is untouched");
      Directory.Delete(m.At("linked"));
    });
    Case("linked program folder",m=>{
      Install(m,"0.9.0");
      string outside=Path.Combine(Home,m.Name+"-outside");
      Directory.Move(m.At("locales"),outside);
      Junction(m.At("locales"),outside);
      Refused(m,()=>Install(m,"0.10.0"));
      Directory.Delete(m.At("locales"));
    });
    Case("remove",m=>{
      Install(m,"0.9.0");
      Remove(m,"0.9.0");
      Check(!Directory.Exists(m.Root) && !File.Exists(m.Link) && m.Registered("DisplayVersion")==null,"all gone");
      Clean(m);
    });
    Case("remove keeps personal files",m=>{
      Install(m,"0.9.0");
      m.Put("notes.txt","mine");
      m.Put(@"resources\runtime\a\mine.txt","mine");
      m.Put(Catalog.Diagnostic,"log");
      Remove(m,"0.9.0");
      var rest=Directory.GetFiles(m.Root,"*",SearchOption.AllDirectories).Select(x=>x.Substring(m.Root.Length+1)).OrderBy(x=>x).ToArray();
      Check(rest.SequenceEqual(new[]{"notes.txt",@"resources\runtime\a\mine.txt"}),"only personal files remain: "+String.Join(", ",rest));
      Clean(m);
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      Check(File.ReadAllText(m.At("notes.txt"))=="mine","notes survive a later install");
    });
    Case("shortcut made by a person",m=>{
      Install(m,"0.9.0");
      dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
      var link=shell.CreateShortcut(m.Link);
      link.Hotkey="Ctrl+Alt+J";
      link.Save();
      byte[] edited=File.ReadAllBytes(m.Link);
      Install(m,"0.10.0");
      Check(File.ReadAllBytes(m.Link).SequenceEqual(edited),"an adjusted shortcut stays as it is");
      link=shell.CreateShortcut(m.Link);
      link.TargetPath=Path.Combine(Environment.SystemDirectory,"notepad.exe");
      link.Save();
      edited=File.ReadAllBytes(m.Link);
      Install(m,"0.10.0");
      Remove(m,"0.10.0");
      Check(File.ReadAllBytes(m.Link).SequenceEqual(edited),"a shortcut to another program is never changed");
    });
    Case("shortcut in an odd state",m=>{
      Install(m,"0.9.0");
      byte[] link=File.ReadAllBytes(m.Link);
      File.SetAttributes(m.Link,FileAttributes.ReadOnly);
      Install(m,"0.10.0");
      Check(File.ReadAllBytes(m.Link).SequenceEqual(link) && File.GetAttributes(m.Link).HasFlag(FileAttributes.ReadOnly),"a read-only shortcut stays as it is");
      Check(Refused(m,()=>Remove(m,"0.10.0",At("published"))) is Stop,"stopped after the shortcut was removed");
      Check(File.GetAttributes(m.Link).HasFlag(FileAttributes.ReadOnly),"it comes back read-only");
      Remove(m,"0.10.0");
      Check(!File.Exists(m.Link),"a read-only shortcut is removed");

      Install(m,"0.9.0");
      File.WriteAllBytes(m.Link,new byte[0]);
      Check(Refused(m,()=>Install(m,"0.10.0",At("published"))) is Stop,"stopped after an empty shortcut was replaced");
      Install(m,"0.10.0");
      Registered(m,"0.10.0");
      File.WriteAllBytes(m.Link,new byte[0]);
      Remove(m,"0.10.0");
      Check(!File.Exists(m.Link),"an empty shortcut is removed");

      Install(m,"0.9.0");
      using(File.Open(m.Link,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)) {
        Check(Refused(m,()=>Install(m,"0.10.0")) is Busy,"shortcut open");
        Check(Refused(m,()=>Remove(m,"0.9.0")) is Busy,"shortcut open, remove");
      }
      // A short read only delays the change.
      var held=File.Open(m.Link,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
      using(new Timer(_=>held.Dispose(),null,700,Timeout.Infinite)) Install(m,"0.10.0");
      Registered(m,"0.10.0");
    });
    Case("editions side by side",m=>{
      var peer=m.Peer();
      Install(peer,"0.9.0");
      Install(m,"0.9.0");
      Install(m,"0.10.0");
      Installed(peer,"0.9.0");
      Registered(peer,"0.9.0");
      Remove(m,"0.10.0");
      Installed(peer,"0.9.0");
      Registered(peer,"0.9.0");
    });
    Case("trial",m=>{
      Install(m,"0.9.0");
      string record=m.Registered("InstallLocation"),trial=Path.Combine(m.Programs,"trial");
      byte[] link=File.ReadAllBytes(m.Link);
      Install(m,"0.10.0",null,trial,true);
      Installed(m,"0.10.0",trial);
      Refused(m,()=>Install(m,"0.10.0",null,trial,true));
      Remove(m,"0.10.0",null,trial);
      Check(!Directory.Exists(trial) && m.Registered("InstallLocation")==record && File.ReadAllBytes(m.Link).SequenceEqual(link),"only the trial is removed");
      Installed(m,"0.9.0");
      var shell=new WindowsShell(m.Menu,m.Hive);
      shell.RequireApart(m.Catalog,Path.Combine(Home,"none"),trial);
      foreach(string path in new[]{m.Root,m.At("inside"),m.Programs,m.Root.ToUpperInvariant()})
        Throws<InvalidDataException>(()=>shell.RequireApart(m.Catalog,Path.Combine(Home,"none"),path));
    });

    Case("stopped at every step",m=>{
      foreach(string point in new[]{"unpacked","reserved","moved","published"}) {
        Check(Refused(m,()=>Install(m,"0.9.0",At(point))) is Stop,"fresh "+point);
      }
      Install(m,"0.9.0");
      m.Put("notes.txt","mine");
      foreach(string point in new[]{"unpacked","reserved","moved","published"})
        Check(Refused(m,()=>Install(m,"0.10.0",At(point))) is Stop,"upgrade "+point);
      foreach(string point in new[]{"reserved","moved","published"})
        Check(Refused(m,()=>Remove(m,"0.9.0",At(point))) is Stop,"remove "+point);
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
    });
    Case("refused",m=>{
      Install(m,"0.9.0");
      string app=m.At(m.Catalog.App),asar=m.At(Catalog.Asar);
      byte[] original=File.ReadAllBytes(asar);

      File.WriteAllText(asar,"foreign");
      Check(Refused(m,()=>Install(m,"0.10.0")) is InvalidDataException,"unknown archive");
      Check(Refused(m,()=>Remove(m,"0.9.0")) is InvalidDataException,"unknown archive, remove");
      File.WriteAllBytes(asar,original);

      m.Put(@"resources\new\file.js","mine");
      Check(Refused(m,()=>Install(m,"0.10.0")) is InvalidDataException,"a personal file has the name of a new one");
      Directory.Delete(m.At(@"resources\new"),true);

      m.Put(@"resources\new","mine");
      Check(Refused(m,()=>Install(m,"0.10.0")) is InvalidDataException,"a personal file has the name of a new folder");
      File.Delete(m.At(@"resources\new"));

      m.Put(m.Catalog.Other+".exe","peer");
      Check(Refused(m,()=>Install(m,"0.10.0")) is InvalidDataException,"the other edition is inside");
      File.Delete(m.At(m.Catalog.Other+".exe"));

      using(var key=Registry.CurrentUser.OpenSubKey(m.Hive+m.Catalog.Key,true)) {
        foreach(var change in new Dictionary<string,string>{{"InstallLocation",Path.Combine(Home,"other")},{"UninstallString","calc"}}) {
          string before=(string)key.GetValue(change.Key);
          key.SetValue(change.Key,change.Value);
          Check(Refused(m,()=>Install(m,"0.10.0")) is InvalidDataException,"registration "+change.Key);
          key.SetValue(change.Key,before);
        }
        // The program files outrank a wrong version number in the records.
        key.SetValue("DisplayVersion","0.8.0");
        File.Delete(m.At(Catalog.Asar));
        Check(Refused(m,()=>Install(m,"0.10.0")) is InvalidDataException,"a wrong number and no archive");
        File.WriteAllBytes(asar,original);
        key.SetValue("DisplayVersion","0.9.0");
        key.SetValue("Extra","1");
        Check(Refused(m,()=>Install(m,"0.10.0")) is InvalidDataException,"unknown record");
        Check(Refused(m,()=>Remove(m,"0.9.0")) is InvalidDataException,"unknown record, remove");
        key.DeleteValue("Extra");
      }
      var peer=m.Peer();
      using(var key=Registry.CurrentUser.CreateSubKey(m.Hive+peer.Catalog.Key)) key.SetValue("InstallLocation",m.At("inside"));
      Check(Refused(m,()=>Install(m,"0.10.0")) is InvalidDataException,"the other edition is registered inside");
      Registry.CurrentUser.DeleteSubKeyTree(m.Hive+peer.Catalog.Key);

      Install(m,"0.10.0");
      Check(Refused(m,()=>Install(m,"0.9.0")) is InvalidDataException,"an older setup does not replace a newer version");
    });
    Case("in use",m=>{
      Install(m,"0.9.0");
      foreach(string name in new[]{m.Catalog.App,Catalog.Host,Catalog.Asar,@"resources\large.bin"})
        using(File.Open(m.At(name),FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)) {
          // Only a folder rename notices a shared reader.
        }
      using(File.Open(m.At(m.Catalog.App),FileMode.Open,FileAccess.Read,FileShare.Read)) {
        Check(Refused(m,()=>Install(m,"0.10.0")) is Busy,"program open");
        Check(Refused(m,()=>Remove(m,"0.9.0")) is Busy,"program open, remove");
      }
      using(File.Open(m.At(@"resources\large.bin"),FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
        Check(Refused(m,()=>Install(m,"0.10.0")) is Busy,"data file open");
      // A short read, such as a virus scan, only delays the swap.
      var held=File.Open(m.At(@"resources\large.bin"),FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
      using(new Timer(_=>held.Dispose(),null,1500,Timeout.Infinite)) Install(m,"0.10.0",at=>{});
      Installed(m,"0.10.0");
      Clean(m);
    });
    Case("damaged setup",m=>{
      Install(m,"0.9.0");
      string kit=Kit(m,"0.10.0"),bad=Path.Combine(Home,"bad-"+m.Name);
      Directory.CreateDirectory(bad);
      File.Copy(Path.Combine(kit,Catalog.Recovery),Path.Combine(bad,Catalog.Recovery));
      byte[] bytes=File.ReadAllBytes(Path.Combine(kit,"payload.bin"));
      foreach(int at in new[]{0,20,bytes.Length/2,bytes.Length-5}) {
        bytes[at]^=0x55;
        File.WriteAllBytes(Path.Combine(bad,"payload.bin"),bytes);
        bytes[at]^=0x55;
        Refused(m,()=>Install(m,"0.10.0",null,null,false,bad));
      }
      File.WriteAllBytes(Path.Combine(bad,"payload.bin"),bytes.Take(bytes.Length-1).ToArray());
      Refused(m,()=>Install(m,"0.10.0",null,null,false,bad));
      var wrong=Known(m,"0.10.0");
      wrong.Current.Files[@"locales\same.pak"]=Sha(new byte[]{1});
      Refused(m,()=>Install(m,"0.10.0",null,null,false,null,wrong));
      wrong=Known(m,"0.10.0");
      wrong.Current.Files.Add("missing.txt",Sha(new byte[]{1}));
      Refused(m,()=>Install(m,"0.10.0",null,null,false,null,wrong));
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      Clean(m);
    });
    Case("records behind the files",m=>{
      Install(m,"0.9.0");
      using(var key=Registry.CurrentUser.OpenSubKey(m.Hive+m.Catalog.Key,true)) key.SetValue("DisplayVersion","0.8.0");
      Install(m,"0.10.0");
      Installed(m,"0.10.0");
      Registered(m,"0.10.0");
    });
    if (steps) Case("killed between steps",m=>{
      foreach(string point in new[]{"unpacked","reserved","moved","published"}) {
        Child(m,"0.9.0",point);
        Install(m,"0.9.0");
        Installed(m,"0.9.0");
        Registered(m,"0.9.0");
        Clean(m);
        Remove(m,"0.9.0");
        Clean(m);
      }
      foreach(string point in new[]{"unpacked","reserved","moved","published","committed"}) {
        Install(m,"0.9.0");
        m.Put("notes.txt","mine");
        Child(m,"0.10.0",point);
        Install(m,"0.10.0");
        Installed(m,"0.10.0");
        Registered(m,"0.10.0");
        Check(File.ReadAllText(m.At("notes.txt"))=="mine","notes after upgrade "+point);
        Clean(m);
        Remove(m,"0.10.0");
        Check(Directory.GetFileSystemEntries(m.Root).Length==1,"only notes");
      }
      foreach(string point in new[]{"reserved","moved","published","committed"}) {
        Install(m,"0.9.0");
        Child(m,"0.9.0",point,"remove");
        Install(m,"0.10.0");
        Installed(m,"0.10.0");
        Registered(m,"0.10.0");
        Check(File.ReadAllText(m.At("notes.txt"))=="mine","notes after remove "+point);
        Clean(m);
        Remove(m,"0.10.0");
      }
    });
    else Case("killed",m=>{
      foreach(string point in new[]{"unpacked","moved","published"}) {
        Child(m,"0.9.0",point);
        // Only unpacked files in a private folder may remain.
        Check(!Directory.Exists(m.Root) && !File.Exists(m.Link) && m.Registered("DisplayVersion")==null && Beside(m).Length==1,"fresh "+point);
        Install(m,"0.9.0");
        Clean(m);
        Remove(m,"0.9.0");
      }
      Install(m,"0.9.0");
      m.Put("notes.txt","mine");
      foreach(string point in new[]{"unpacked","reserved","moved","published"}) {
        Child(m,"0.10.0",point);
        Installed(m,"0.9.0");
        Registered(m,"0.9.0");
        Check(File.ReadAllText(m.At("notes.txt"))=="mine" && Beside(m).Length==1,"upgrade "+point);
      }
      // After the commit only the old copy is left to delete.
      Child(m,"0.10.0","committed");
      Installed(m,"0.10.0");
      Registered(m,"0.10.0");
      Check(File.ReadAllText(m.At("notes.txt"))=="mine" && Beside(m).Length>=1,"upgrade committed");
      Install(m,"0.10.0");
      Clean(m);
      Child(m,"0.10.0","committed","remove");
      Check(!File.Exists(m.At(m.Catalog.App)) && File.ReadAllText(m.At("notes.txt"))=="mine" && m.Registered("DisplayVersion")==null,"remove committed");
      Install(m,"0.10.0");
      Clean(m);
    });
    // Only Personal had this version.
    if (editions.Contains(true)) return;
    var first=new Machine("p-first",false);
    Install(first,"0.9.0");
    foreach(var file in Files(first,"0.7.1")) File.WriteAllBytes(first.At(file.Key),file.Value);
    File.WriteAllBytes(first.At(Catalog.Recovery),Uninstaller(first,"0.7.1"));
    using(var key=Registry.CurrentUser.OpenSubKey(first.Hive+first.Catalog.Key,true)) {
      key.SetValue("DisplayName","AG Desktop");
      key.SetValue("DisplayVersion","0.7.1");
    }
    Install(first,"0.10.0");
    Installed(first,"0.10.0");
    Registered(first,"0.10.0");
    Clean(first);
    Console.WriteLine("ok oldest version");
  }

  [DllImport("KtmW32",CharSet=CharSet.Unicode)]
  static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateTransaction(IntPtr a,IntPtr b,uint c,uint d,uint e,uint f,string name);
  static Microsoft.Win32.SafeHandles.SafeFileHandle Transaction() { return CreateTransaction(IntPtr.Zero,IntPtr.Zero,0,0,0,0,"AG Desktop test"); }

  static void Junction(string link,string target) {
    using(var run=Process.Start(new ProcessStartInfo("cmd.exe","/d /c mklink /J \""+link+"\" \""+target+"\"") { UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true })) {
      run.WaitForExit();
      Check(run.ExitCode==0,"junction");
    }
  }
  static void Child(Machine m,string version,string point,string command="install") {
    Kit(m,version);
    string arguments=String.Join(" ",new[]{"kill",command,m.Name,m.Employee?"employee":"personal",m.Hive,version,point,steps?"steps":"kernel"}.Select(x=>"\""+x.TrimEnd('\\')+"\""));
    using(var run=Process.Start(new ProcessStartInfo(Process.GetCurrentProcess().MainModule.FileName,arguments) { UseShellExecute=false })) {
      run.WaitForExit();
      Check(run.ExitCode==-1,"the child was killed, exit "+run.ExitCode);
    }
  }

  // Time the measured release, compiled in as the catalogue, in a chosen
  // folder. run <install|trial|remove> <root> <kit>
  static void Measure(string[] args) {
    string root=args[2],kit=args[3];
    var catalog=Catalog.Read();
    string menu=Path.Combine(Path.GetDirectoryName(root),"menu");
    Directory.CreateDirectory(menu);
    var shell=new WindowsShell(menu,Hive+"measure\\");
    var clock=Stopwatch.StartNew();
    int step=0;
    Action<int,int> meter=(next,part)=>{ if (next>step) { step=next; Console.WriteLine("  step "+next+" at "+clock.ElapsedMilliseconds+" ms"); } };
    Action<string> at=point=>Console.WriteLine("  "+point+" at "+clock.ElapsedMilliseconds+" ms");
    if (args[1]=="remove") new Engine(catalog,root,shell,at,meter).Remove(Path.Combine(kit,Catalog.Recovery));
    else using(var payload=new Payload(Path.Combine(kit,"payload.bin")))
      new Engine(catalog,root,args[1]=="install"?shell:null,at,meter).Install(payload,Path.Combine(kit,Catalog.Recovery));
    Console.WriteLine(args[1]+" "+clock.ElapsedMilliseconds+" ms");
  }

  [STAThread]
  static int Main(string[] args) {
    try {
      if (args.Length>0 && args[0]=="kill") {
        steps=args[7]=="steps";
        Home=Path.Combine(Home,args[3]+"-"+args[7]);
        var m=new Machine(args[2],args[3]=="employee",args[4]+"\\");
        Action<string> kill=at=>{ if (at==args[6]) { Process.GetCurrentProcess().Kill(); Thread.Sleep(Timeout.Infinite); } };
        if (args[1]=="install") Install(m,args[5],kill); else Remove(m,args[5],kill);
        return 9;
      }
      if (args.Length>0 && args[0]=="run") { Measure(args); return 0; }
      if (args.Length>0 && args[0]=="wait") { Console.WriteLine("ready"); Thread.Sleep(60000); return 0; }
      // link <root> <program> <file>: the shortcut that setup would publish.
      if (args.Length>0 && args[0]=="link") { File.WriteAllBytes(args[3],WindowsShell.Shortcut(args[1],args[2])); return 0; }
      // <personal|employee> <kernel|steps>
      Engine.Patience=2500;
      editions=new[]{args[0]=="employee"};
      steps=args[1]=="steps";
      Home=Path.Combine(Home,args[0]+"-"+args[1]);
      using(var tx=Transaction()) if (!steps && !new WindowsShell("").Transacts(tx)) {
        Console.WriteLine("SKIP registry transactions do not work here");
        return 0;
      }
      try { Cases(); }
      finally {
        string mine=Process.GetCurrentProcess().Id+"-";
        using(var all=Registry.CurrentUser.OpenSubKey(Hive.TrimEnd('\\'),true))
          if (all!=null) foreach(string name in all.GetSubKeyNames()) if (name.StartsWith(mine)) all.DeleteSubKeyTree(name);
      }
      Console.WriteLine("PASS "+passed);
      return 0;
    } catch(Exception e) {
      Console.WriteLine(e);
      return 1;
    }
  }
}
