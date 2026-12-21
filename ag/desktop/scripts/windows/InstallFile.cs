// Inbox .NET Framework, x64. No ordinary path delete, shell operations,
// recursion through unknown trees, or overwrite-by-name. A handle inspected
// here is the only handle that can later move or retire that object.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace AgSetup {
  internal sealed class InstallFile : IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    struct Info {
      internal uint attributes, createdLow, createdHigh, accessLow, accessHigh, writeLow,
        writeHigh, volume, sizeHigh, sizeLow, links, high, low;
    }
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security,
      uint create, uint flags, IntPtr template);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileTransactedW(string name,uint access,uint share,IntPtr security,
      uint create,uint flags,IntPtr template,SafeFileHandle tx,IntPtr mini,IntPtr ext);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateDirectoryTransactedW(string template,string name,IntPtr security,SafeFileHandle tx);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFileAttributesW(string name);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool GetFileAttributesTransactedW(string name,int level,byte[] info,SafeFileHandle tx);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle h, StringBuilder dst, uint size, uint flags);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h, out Info info);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle h, int kind, byte[] data, int size);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle h, int kind, byte[] data, int size);

    readonly SafeFileHandle handle;
    readonly bool directory;
    internal readonly string Id;
    internal string Name { get; private set; }

    internal static void Require(bool valid) {
      if (!valid) throw new InvalidDataException("Identity or transaction mismatch");
    }
    static void Win(bool valid) {
      if (!valid) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    static string Full(string path) {
      Require(path.Length >= 3 && path.Length < 260 && path[1] == ':' && path[2] == '\\'
        && !path.Contains("/") && Path.GetFullPath(path) == path);
      return @"\\?\" + path;
    }
    internal static bool Present(string path,SafeFileHandle tx=null) {
      if (tx==null ? GetFileAttributesW(Full(path))!=UInt32.MaxValue :
        GetFileAttributesTransactedW(Full(path),0,new byte[36],tx)) return true;
      int e = Marshal.GetLastWin32Error();
      if (e == 2 || e == 3) return false;
      throw new Win32Exception(e);
    }
    internal static void NewDirectory(string path,SafeFileHandle tx) {
      Win(CreateDirectoryTransactedW(null,Full(path),IntPtr.Zero,tx));
    }
    internal InstallFile(string path, bool folder=false, bool sharedRead=false, bool prune=false, SafeFileHandle tx=null, bool create=false, bool probeWrite=false) {
      directory = folder;
      uint access = folder ? 0x80U : 0x80000000U;
      if (prune || (!folder && !sharedRead)) access |= 0x10000;
      uint share=folder?3U:sharedRead?1U:0U;
      uint flags=folder?0x02200000U:0x00200000U;
      // A mapped executable can outlive its last file handle. Requesting
      // write access detects an active image section without a process list.
      if (probeWrite) access|=2U;
      if (create) { Require(tx!=null && !folder && !sharedRead); access|=0x40000000; }
      handle=tx==null ? CreateFileW(Full(path),access,share,IntPtr.Zero,3,flags,IntPtr.Zero) :
        CreateFileTransactedW(Full(path),access,share,IntPtr.Zero,create?1U:3U,flags,IntPtr.Zero,tx,IntPtr.Zero,IntPtr.Zero);
      if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
      try {
        Name = path;
        Id = Check();
      } catch { Dispose(); throw; }
    }
    internal string Check() {
      Info info;
      Win(GetFileInformationByHandle(handle, out info));
      Require(directory ? (info.attributes & 0x410) == 0x10 :
        (info.attributes & 0x411) == 0 && info.links == 1);
      var path = new StringBuilder(1024);
      uint count = GetFinalPathNameByHandleW(handle, path, 1024, 0);
      Require(count > 0 && count < 1024 && String.Equals(path.ToString(), Full(Name), StringComparison.OrdinalIgnoreCase));
      byte[] id = new byte[24];
      Win(GetFileInformationByHandleEx(handle, 18, id, id.Length));
      Require(BitConverter.ToUInt64(id,0) != 0 &&
        (BitConverter.ToUInt64(id,8) != 0 || BitConverter.ToUInt64(id,16) != 0));
      string actual = Hex(id);
      Require(Id == null || Id == actual);
      return actual;
    }
    internal static string Hex(byte[] buffer) {
      return BitConverter.ToString(buffer).Replace("-", "").ToLowerInvariant();
    }
    internal string Hash() {
      using (var stream = Read())
      using (var sha = new SHA256CryptoServiceProvider()) return Hex(sha.ComputeHash(stream));
    }
    internal FileStream Read() {
      var stream = new FileStream(new SafeFileHandle(handle.DangerousGetHandle(),false),FileAccess.Read);
      stream.Position = 0;
      return stream;
    }
    internal void Write(byte[] bytes) {
      using (var stream = new FileStream(new SafeFileHandle(handle.DangerousGetHandle(),false),FileAccess.Write)) {
        stream.Write(bytes,0,bytes.Length);
        stream.Flush(true);
      }
    }
    internal void Move(string to) {
      Require(!directory && IntPtr.Size == 8);
      Check();
      // FILE_RENAME_INFO, ReplaceIfExists=FALSE, RootDirectory=NULL.
      byte[] name = Encoding.Unicode.GetBytes(Full(to));
      var data = new byte[24 + name.Length];
      Buffer.BlockCopy(BitConverter.GetBytes(name.Length),0,data,16,4);
      Buffer.BlockCopy(name,0,data,20,name.Length);
      Win(SetFileInformationByHandle(handle,3,data,data.Length));
      Name = to;
      Check();
    }
    internal void Retire() {
      Check();
      Win(SetFileInformationByHandle(handle,4,new byte[]{1},1));
    }
    public void Dispose() { handle.Dispose(); }
  }

  // Only previously pinned stage objects, never a second path traversal.
  // These ordinary handles outlive the publication transaction. Before
  // commit even the duplicate staged bytes must remain intact on rollback.
  internal sealed class StageCleanup : IDisposable {
    internal readonly List<InstallFile> Items = new List<InstallFile>();
    internal void Collect(Action<string> boundary) {
      for(int i=Items.Count-1; i>=0; --i) {
        // A newly occupied directory must stay, along with its contents.
        // A cleanup refusal cannot turn a committed install into a failure.
        try { Items[i].Retire(); }
        catch (Win32Exception) {}
        catch (InvalidDataException) {}
        catch (IOException) {}
        finally { Items[i].Dispose(); }
        boundary("collected");
      }
    }
    public void Dispose() {
      for(int i=Items.Count-1;i>=0;--i) Items[i].Dispose();
    }
  }

  internal sealed class Pins : IDisposable {
    readonly Dictionary<string,InstallFile> dirs = new Dictionary<string,InstallFile>(StringComparer.OrdinalIgnoreCase);
    readonly List<InstallFile> handles = new List<InstallFile>();
    string stage;
    StageCleanup cleanup;
    internal void Stage(string root,StageCleanup pending) {
      stage=root;
      cleanup=pending;
      Folder(root);
    }
    internal InstallFile Duplicate(string path) {
      InstallFile.Require(stage!=null && path.StartsWith(stage+"\\",StringComparison.Ordinal));
      Folder(Path.GetDirectoryName(path));
      var file = new InstallFile(path);
      cleanup.Items.Add(file);
      return file;
    }
    internal readonly SafeFileHandle Tx;
    internal Pins(SafeFileHandle tx) { Tx=tx; }
    public bool Exists(string path) {
      string parent=Path.GetDirectoryName(path);
      if (!dirs.ContainsKey(parent)) {
        if (!Exists(parent)) return false;
        Folder(parent);
      }
      return InstallFile.Present(path,Tx);
    }
    public InstallFile File(string path, bool shared=false, bool create=false, bool probeWrite=false) {
      Folder(Path.GetDirectoryName(path));
      var h = new InstallFile(path,false,shared,false,Tx,create,probeWrite);
      handles.Add(h);
      return h;
    }
    public InstallFile Folder(string path, bool create=false) {
      InstallFile cached;
      if (dirs.TryGetValue(path,out cached)) return cached;
      var parent = Path.GetDirectoryName(path);
      if (String.IsNullOrEmpty(parent)) {
        InstallFile.Require(new DriveInfo(path).DriveType == DriveType.Fixed);
      } else {
        Folder(parent, create);
      }
      if (create && !InstallFile.Present(path,Tx)) InstallFile.NewDirectory(path,Tx);
      bool staged=stage!=null && (path==stage || path.StartsWith(stage+"\\",StringComparison.Ordinal));
      var dir = new InstallFile(path,true,false,staged,staged?null:Tx);
      if (staged) cleanup.Items.Add(dir);
      else handles.Add(dir);
      dirs[path] = dir;
      return dir;
    }
    public void Dispose() {
      for (int i=handles.Count-1;i>=0;--i) handles[i].Dispose();
      handles.Clear();
    }
  }
}
