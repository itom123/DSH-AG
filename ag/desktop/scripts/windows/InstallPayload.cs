// One packed payload instead of thousands of installer entries. The files are
// joined in a fixed order and cut into blocks that Windows compresses and
// expands independently, so several threads can unpack at once.
//
// Layout: "AGPAYLD1", packed index length, index length, packed index, blocks.
// Index: block size, total bytes, block count and packed block lengths, then
// every file's name, size and modified time. Hashes are not stored here. The
// catalogue compiled into the helper decides which bytes are acceptable.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace AgSetup {
  internal static class Lzms {
    const uint Algorithm=5;
    [DllImport("cabinet",SetLastError=true)] static extern bool CreateCompressor(uint algorithm,IntPtr allocation,out IntPtr handle);
    [DllImport("cabinet",SetLastError=true)] static extern bool SetCompressorInformation(IntPtr handle,int kind,ref uint value,IntPtr size);
    [DllImport("cabinet",SetLastError=true)] static extern bool Compress(IntPtr handle,byte[] source,IntPtr length,byte[] target,IntPtr capacity,out IntPtr used);
    [DllImport("cabinet",SetLastError=true)] static extern bool CloseCompressor(IntPtr handle);
    [DllImport("cabinet",SetLastError=true)] static extern bool CreateDecompressor(uint algorithm,IntPtr allocation,out IntPtr handle);
    [DllImport("cabinet",SetLastError=true)] static extern bool Decompress(IntPtr handle,byte[] source,IntPtr length,byte[] target,IntPtr capacity,out IntPtr used);
    [DllImport("cabinet",SetLastError=true)] static extern bool CloseDecompressor(IntPtr handle);
    static void Win(bool valid) {
      if (!valid) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    internal static byte[] Pack(byte[] source) {
      IntPtr handle,used;
      Win(CreateCompressor(Algorithm,IntPtr.Zero,out handle));
      try {
        uint block=(uint)Math.Max(source.Length,1<<20);
        Win(SetCompressorInformation(handle,1,ref block,new IntPtr(4)));
        var target=new byte[source.Length+source.Length/8+65536];
        Win(Compress(handle,source,new IntPtr(source.Length),target,new IntPtr(target.Length),out used));
        Array.Resize(ref target,used.ToInt32());
        return target;
      } finally { CloseCompressor(handle); }
    }
    internal static byte[] Unpack(byte[] source,int length) {
      IntPtr handle,used;
      Win(CreateDecompressor(Algorithm,IntPtr.Zero,out handle));
      try {
        var target=new byte[length];
        Win(Decompress(handle,source,new IntPtr(source.Length),target,new IntPtr(length),out used));
        InstallFile.Require(used.ToInt64()==length);
        return target;
      } finally { CloseDecompressor(handle); }
    }
  }

  internal sealed class Payload : IDisposable {
    internal const string Magic="AGPAYLD1";
    internal struct Item { internal string Name; internal long Size,Start,Written; }
    readonly FileStream file;
    readonly int block;
    readonly long total,data;
    readonly int[] lengths;
    internal readonly Item[] Items;
    internal long Total { get { return total; } }

    internal Payload(string path) {
      file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read,1<<20,FileOptions.SequentialScan);
      try {
        var reader=new BinaryReader(file,Encoding.UTF8);
        InstallFile.Require(Encoding.ASCII.GetString(reader.ReadBytes(8))==Magic);
        int packed=reader.ReadInt32(),plain=reader.ReadInt32();
        InstallFile.Require(packed>0 && plain>0 && packed<(1<<26) && plain<(1<<27));
        var index=new BinaryReader(new MemoryStream(Lzms.Unpack(reader.ReadBytes(packed),plain)),Encoding.UTF8);
        block=index.ReadInt32();
        total=index.ReadInt64();
        lengths=new int[index.ReadInt32()];
        InstallFile.Require(block>=(1<<16) && block<=(1<<26) && total>=0 && lengths.Length==(total+block-1)/block);
        long size=0;
        for(int i=0;i<lengths.Length;i++) { lengths[i]=index.ReadInt32(); InstallFile.Require(lengths[i]>0); size+=lengths[i]; }
        Items=new Item[index.ReadInt32()];
        long start=0;
        for(int i=0;i<Items.Length;i++) {
          Items[i]=new Item { Name=index.ReadString(),Size=index.ReadInt64(),Written=index.ReadInt64(),Start=start };
          InstallFile.Require(Items[i].Size>=0);
          start+=Items[i].Size;
        }
        data=file.Position;
        InstallFile.Require(start==total && data+size==file.Length);
      } catch { file.Dispose(); throw; }
    }
    public void Dispose() { file.Dispose(); }

    // Write every file below a folder that the caller created. Each file is
    // created new, hashed while it is written, and closed before the next one,
    // so that virus scanning overlaps with unpacking. Nothing here follows a
    // path that existed before.
    internal void Extract(string root,Func<string,string> digest,int threads,Action<long> progress) {
      var blocks=new byte[lengths.Length][];
      var ready=new ManualResetEventSlim[lengths.Length];
      var uses=new int[lengths.Length];
      for(int i=0;i<ready.Length;i++) ready[i]=new ManualResetEventSlim();
      foreach(var item in Items)
        if (item.Size>0) for(long b=item.Start/block;b<=(item.Start+item.Size-1)/block;b++) uses[b]++;
      Exception failure=null;
      int nextBlock=-1,nextFile=-1;
      long done=0;
      var window=new SemaphoreSlim(threads+2);
      var reading=new object();
      Action<Exception> fail=e=>{
        Interlocked.CompareExchange(ref failure,e,null);
        // Wake every waiter. Each loop checks for the failure first.
        foreach(var item in ready) item.Set();
        window.Release(threads);
      };
      ThreadStart expand=()=>{
        try {
          while(failure==null) {
            window.Wait();
            if (failure!=null) return;
            int b;
            byte[] source;
            lock(reading) {
              b=++nextBlock;
              if (b>=lengths.Length) { window.Release(); return; }
              if (b==0) file.Position=data;
              source=new byte[lengths[b]];
              for(int at=0;at<source.Length;) {
                int n=file.Read(source,at,source.Length-at);
                InstallFile.Require(n>0);
                at+=n;
              }
            }
            blocks[b]=Lzms.Unpack(source,(int)Math.Min(block,total-(long)b*block));
            ready[b].Set();
          }
        } catch(Exception e) { fail(e); }
      };
      ThreadStart write=()=>{
        try {
          int i;
          while(failure==null && (i=Interlocked.Increment(ref nextFile))<Items.Length) {
            var item=Items[i];
            string expected=digest(item.Name);
            InstallFile.Require(expected!=null);
            using(var sha=new SHA256CryptoServiceProvider())
            using(var target=Disk.Create(root+"\\"+item.Name)) {
              for(long at=0;at<item.Size;) {
                int b=(int)((item.Start+at)/block),offset=(int)((item.Start+at)%block);
                ready[b].Wait();
                if (failure!=null) return;
                var bytes=blocks[b];
                int count=(int)Math.Min(item.Size-at,bytes.Length-offset);
                target.Write(bytes,offset,count);
                sha.TransformBlock(bytes,offset,count,null,0);
                at+=count;
                if (Interlocked.Decrement(ref uses[b])==0) { blocks[b]=null; window.Release(); }
                long sum=Interlocked.Add(ref done,count);
                if (progress!=null) progress(sum);
              }
              sha.TransformFinalBlock(new byte[0],0,0);
              InstallFile.Require(InstallFile.Hex(sha.Hash)==expected);
              Disk.Send(target);
              Disk.Stamp(target.SafeFileHandle,item.Written);
            }
          }
        } catch(Exception e) { fail(e); }
      };
      var pool=new List<Thread>();
      for(int i=0;i<threads;i++) { pool.Add(new Thread(expand)); pool.Add(new Thread(write)); }
      foreach(var thread in pool) thread.Start();
      foreach(var thread in pool) thread.Join();
      if (failure!=null) throw new IOException("Unpacking failed",failure);
    }
  }
}
