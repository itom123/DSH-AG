// Raw Windows observations only. No registry, shell, profiles or installer execution.
// A held file denies replacement and writes until release/process exit. Parent
// directories remain pinned. This is not a production updater authorization broker.
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal sealed class UpdateCollector {
  [StructLayout(LayoutKind.Sequential)] struct Info {
    internal uint attr; internal System.Runtime.InteropServices.ComTypes.FILETIME created,accessed,written;
    internal uint volume, high,low,links,indexHigh,indexLow;
  }
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct TrustFile {
    internal uint size; [MarshalAs(UnmanagedType.LPWStr)] internal string path;
    internal IntPtr file,subject;
  }
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct TrustData {
    internal uint size; internal IntPtr callback,sip;
    internal uint ui,revocation,choice; internal IntPtr file;
    internal uint action; internal IntPtr state;
    internal IntPtr url; internal uint flags,context;
  }
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileW(string p,uint access,uint share,IntPtr sa,uint mode,uint flags,IntPtr template);
  [DllImport("kernel32",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandleW(SafeFileHandle h,StringBuilder p,uint n,uint flags);
  [DllImport("kernel32",SetLastError=true)] static extern SafeFileHandle OpenProcess(uint access,bool inherit,int pid);
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool QueryFullProcessImageNameW(SafeFileHandle h,uint flags,StringBuilder p,ref uint n);
  [DllImport("kernel32",SetLastError=true)] static extern bool GetProcessTimes(SafeFileHandle h,out long create,out long exit,out long kernel,out long user);
  [DllImport("kernel32",SetLastError=true)] static extern bool GetExitCodeProcess(SafeFileHandle h,out uint code);
  [DllImport("advapi32",SetLastError=true)] static extern bool OpenProcessToken(SafeFileHandle h,uint access,out SafeFileHandle token);
  [DllImport("wintrust",ExactSpelling=true)] static extern int WinVerifyTrust(IntPtr hwnd,ref Guid action,ref TrustData data);
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetDiskFreeSpaceExW(string path,out ulong available,out ulong total,out ulong free);
  sealed class Lease : IDisposable {
    internal FileStream file; internal string path; internal List<SafeFileHandle> parents=new List<SafeFileHandle>();
    public void Dispose() { if(file!=null)file.Dispose(); foreach(var h in parents)h.Dispose(); }
  }
  static readonly JavaScriptSerializer json=new JavaScriptSerializer();
  static readonly Dictionary<string,Lease> leases=new Dictionary<string,Lease>();
  static void Need(bool valid) { if(!valid)throw new InvalidDataException("observation-refused"); }
  static void Win(bool ok) { if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error()); }
  static string Hex(byte[] b) { return BitConverter.ToString(b).Replace("-","").ToLowerInvariant(); }
  static string Final(SafeFileHandle h) {
    var p=new StringBuilder(32768); uint n=GetFinalPathNameByHandleW(h,p,(uint)p.Capacity,0);
    Win(n>0 && n<p.Capacity); return p.ToString();
  }
  static void Plain(SafeFileHandle h,bool directory) {
    Info i; Win(GetFileInformationByHandle(h,out i));
    Need((i.attr&0x400)==0 && ((i.attr&0x10)!=0)==directory && (directory || i.links==1));
  }
  static Lease Open(string path) {
    Need(Path.IsPathRooted(path) && !path.StartsWith(@"\\") && path==Path.GetFullPath(path) && path.IndexOf(':',2)<0);
    var lease=new Lease{path=path};
    try {
      var chain=new List<string>(); var parent=Path.GetDirectoryName(path);
      while(!String.IsNullOrEmpty(parent)){chain.Add(parent);parent=Path.GetDirectoryName(parent);}
      chain.Reverse();
      foreach(var p in chain){
        var h=CreateFileW(p,0x80,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
        Win(!h.IsInvalid); lease.parents.Add(h); Plain(h,true);
        Need(String.Equals(Final(h),@"\\?\"+(Path.GetPathRoot(p)==p?p:p.TrimEnd('\\')),StringComparison.OrdinalIgnoreCase));
      }
      var handle=CreateFileW(path,0x80000000,1,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
      Win(!handle.IsInvalid);
      try { Plain(handle,false); Need(String.Equals(Final(handle),@"\\?\"+path,StringComparison.OrdinalIgnoreCase));
        lease.file=new FileStream(handle,FileAccess.Read); }
      catch {handle.Dispose();throw;}
      return lease;
    } catch {lease.Dispose();throw;}
  }
  static object Evidence(string id) {
    Lease l; Need(leases.TryGetValue(id,out l)); Plain(l.file.SafeFileHandle,false);
    string digest; l.file.Position=0;
    using(var hash=SHA256.Create())digest=Hex(hash.ComputeHash(l.file));
    Info i; Win(GetFileInformationByHandle(l.file.SafeFileHandle,out i));
    var file=new TrustFile{size=(uint)Marshal.SizeOf(typeof(TrustFile)),path=l.path,file=l.file.SafeFileHandle.DangerousGetHandle()};
    var ptr=Marshal.AllocHGlobal(Marshal.SizeOf(file));
    int signature;
    try {
      Marshal.StructureToPtr(file,ptr,false);
      var trust=new TrustData{size=(uint)Marshal.SizeOf(typeof(TrustData)),ui=2,revocation=1,choice=1,file=ptr,action=1,flags=0x80};
      var action=new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
      try {signature=WinVerifyTrust(new IntPtr(-1),ref action,ref trust);}
      finally {trust.action=2;WinVerifyTrust(new IntPtr(-1),ref action,ref trust);}
    } finally {Marshal.DestroyStructure(ptr,typeof(TrustFile));Marshal.FreeHGlobal(ptr);}
    string certificate=null;
    if(signature==0) using(var cert=new X509Certificate2(X509Certificate.CreateFromSignedFile(l.path)))certificate=Convert.ToBase64String(cert.RawData);
    return new {id=id,path=l.path,sha256=digest,bytes=l.file.Length,volume=i.volume,fileId=((ulong)i.indexHigh<<32)|i.indexLow,
      held=true,noReplace=true,links=i.links,signatureStatus=signature,certificateDer=certificate,
      revocationPolicy="whole-chain-online-excluding-root",privateAclVerified=false};
  }
  static object ProcessInfo(int pid) {
    using(var h=OpenProcess(0x1000,false,pid)) {
      Win(!h.IsInvalid);var p=new StringBuilder(32768);uint n=(uint)p.Capacity;
      Win(QueryFullProcessImageNameW(h,0,p,ref n));long create,exit,kernel,user;uint code;
      Win(GetProcessTimes(h,out create,out exit,out kernel,out user));Win(GetExitCodeProcess(h,out code));
      SafeFileHandle token;Win(OpenProcessToken(h,8,out token));
      using(token)using(var identity=new WindowsIdentity(token.DangerousGetHandle()))
        return new {pid=pid,executable=p.ToString(),creationFileTime=create,exitCode=code,running=code==259,userSid=identity.User.Value};
    }
  }
  static object Handle(Dictionary<string,object> r) {
    string op=(string)r["op"];
    if(op=="open") {var l=Open((string)r["path"]);var id=Guid.NewGuid().ToString("N");leases.Add(id,l);return Evidence(id);}
    if(op=="measure")return Evidence((string)r["lease"]);
    if(op=="close") {string id=(string)r["lease"];Lease l;Need(leases.TryGetValue(id,out l));leases.Remove(id);l.Dispose();return new{closed=true};}
    if(op=="process")return ProcessInfo(Convert.ToInt32(r["pid"]));
    if(op=="space") {ulong available,total,free;Win(GetDiskFreeSpaceExW((string)r["path"],out available,out total,out free));return new{available=available,total=total,free=free};}
    throw new InvalidDataException("unknown-operation");
  }
  static void Main() {
    try {string line;while((line=Console.ReadLine())!=null){
      if(line.Length>65536)break;
      try {Console.WriteLine(json.Serialize(new{ok=true,value=Handle(json.Deserialize<Dictionary<string,object>>(line))}));}
      catch {Console.WriteLine("{\"ok\":false,\"code\":\"observation-refused\"}");}
    }} finally {foreach(var l in leases.Values)l.Dispose();}
  }
}
