// Build tool. Joins the listed files, packs them in blocks and writes the
// payload that InstallPayload.cs reads. Files of one type sit together, which
// packs much better than folder order.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;

namespace AgSetup {
  internal static class PackPayload {
    internal static int Main(string[] args) {
      string root=args[0],target=args[2];
      int threads=Int32.Parse(args[3]),block=Int32.Parse(args[4])<<20;
      var names=File.ReadAllLines(args[1],Encoding.UTF8).Where(x=>x!="")
        .OrderBy(x=>Path.GetExtension(x),StringComparer.Ordinal).ThenBy(x=>x,StringComparer.Ordinal).ToArray();
      // No limit on path length, unlike FileInfo.
      var tree=Disk.Scan(root);
      var info=names.Select(name=>tree.Files[name]).ToArray();
      var starts=new long[names.Length+1];
      for(int i=0;i<names.Length;i++) starts[i+1]=starts[i]+info[i].Size;
      long total=starts[names.Length];
      var packed=new byte[(int)((total+block-1)/block)][];
      Parallel.For(0,packed.Length,new ParallelOptions { MaxDegreeOfParallelism=threads },b=>{
        long from=(long)b*block;
        var source=new byte[(int)Math.Min(block,total-from)];
        int i=Array.BinarySearch(starts,from);
        if (i<0) i=~i-1;
        for(int at=0;at<source.Length;i++) {
          long offset=from+at-starts[i];
          int count=(int)Math.Min(info[i].Size-offset,source.Length-at);
          if (count<=0) continue;
          using(var file=Disk.Read(root+"\\"+names[i])) {
            file.Position=offset;
            for(int read=0;read<count;) {
              int n=file.Read(source,at+read,count-read);
              if (n<=0) throw new EndOfStreamException(names[i]);
              read+=n;
            }
          }
          at+=count;
        }
        packed[b]=Lzms.Pack(source);
        if (!Lzms.Unpack(packed[b],source.Length).SequenceEqual(source)) throw new InvalidDataException("Block "+b);
      });
      var memory=new MemoryStream();
      var index=new BinaryWriter(memory,Encoding.UTF8);
      index.Write(block);
      index.Write(total);
      index.Write(packed.Length);
      foreach(var item in packed) index.Write(item.Length);
      index.Write(names.Length);
      for(int i=0;i<names.Length;i++) {
        index.Write(names[i]);
        index.Write(info[i].Size);
        index.Write(info[i].Written);
      }
      index.Flush();
      var head=Lzms.Pack(memory.ToArray());
      using(var writer=new BinaryWriter(new FileStream(target,FileMode.CreateNew,FileAccess.Write))) {
        writer.Write(Encoding.ASCII.GetBytes(Payload.Magic));
        writer.Write(head.Length);
        writer.Write((int)memory.Length);
        writer.Write(head);
        foreach(var item in packed) writer.Write(item);
      }
      Console.WriteLine(names.Length+" files, "+(total>>20)+" MB packed to "+(new FileInfo(target).Length>>20)+" MB");
      return 0;
    }
  }
}
