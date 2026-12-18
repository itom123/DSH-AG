# Capture only the actual candidate's language and welcome dialogs. This
# test creates a private Win32 desktop, never switches to it, never clicks
# Install, and cannot attach to a user's running app or installed shortcut.
# It checks the welcome art, the window icon and the bitmaps the setup has
# unpacked. Finish and progress pages only follow Install, so a surrogate
# uses the same UI with synthetic counts, no payload and no uninstaller.
# Its files keep a surrogate- prefix. It cannot prove a file was verified.
$ErrorActionPreference = 'Stop'
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid version' }
$base = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\..\..\output\AG-Desktop-$version"))
$setup = Get-Item -LiteralPath (Join-Path $base "Windows\AG-Desktop-$version-win-x64-setup.exe")
if ($setup.VersionInfo.ProductName -ne 'AG_>' -or $setup.VersionInfo.FileVersion -ne $version -or
    $setup.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected setup' }
$out = Join-Path $base 'evidence'
[void][IO.Directory]::CreateDirectory($out)
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $setup.FullName).Hash.ToLowerInvariant()
$desktop = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
# scripts/installer.mjs compiled the candidate from these staged files.
$stage = Join-Path $desktop '.tmp-build'
$art = [ordered]@{
  icon = (Join-Path $stage 'ag.ico'); wizard = (Join-Path $stage 'ag-strike.bmp'); header = (Join-Path $stage 'ag-header.bmp')
}
$digest = { param($file) (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant() }
$shipped = Join-Path $base 'Windows\AG Desktop\resources\ag.ico'
if ((& $digest $art.icon) -ne (& $digest $shipped)) { throw 'Setup icon differs from the packaged light icon' }
$compiler = if ($env:MAKENSIS) { $env:MAKENSIS } else { Join-Path $desktop '..\.tmp-ag-lab\nsis-3.13\Bin\makensis.exe' }
. (Join-Path $PSScriptRoot 'icon-pixels.ps1')
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition (@"
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Threading;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;

public static class SetupPreview {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct Startup {
    public int size;
    public string reserved, desktop, title;
    public uint x,y,width,height,charsX,charsY,attr,flags;
    public ushort show, bytes;
    public IntPtr pad,stdin,stdout,stderr;
  }
  [StructLayout(LayoutKind.Sequential)] struct Info {public IntPtr process,thread; public int pid,tid;}
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int l,t,r,b; }
  [StructLayout(LayoutKind.Sequential)] struct Contrast { public int size,flags; public IntPtr scheme; }
  [DllImport("user32.dll")] static extern bool SystemParametersInfoW(uint action,int size,ref Contrast data,uint flags);
  delegate bool Visitor(IntPtr h, IntPtr data);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,uint flags,uint access,IntPtr attributes);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desk);
  [DllImport("user32.dll",SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desk);
  [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int tid);
  [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpi);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string file,StringBuilder command,IntPtr a,IntPtr b,bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out Info info);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h,uint ms);
  static bool Exited(IntPtr process,uint ms) {
    var result=WaitForSingleObject(process,ms);
    if(result==0)return true;
    if(result==258)return false;
    throw new Win32Exception();
  }
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h,out uint code);
  [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desktop,Visitor cb,IntPtr lp);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h,Visitor cb,IntPtr lp);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h,int id);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder buf,int n);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,IntPtr w,StringBuilder buf,uint flags,uint time,out IntPtr result);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")] static extern IntPtr SendMessageTimeoutP(IntPtr h,uint msg,IntPtr w,IntPtr l,uint flags,uint time,out IntPtr result);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr h,uint msg,IntPtr w,IntPtr l);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="GetClassLongPtrW")] static extern IntPtr GetClassLongPtr(IntPtr h,int index);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  public static Dictionary<int,AGIconPixels.Layer> Light, Dark;
  public static readonly Dictionary<string,object> Candidate = new Dictionary<string,object>();
  public static readonly Dictionary<string,object> Surrogate = new Dictionary<string,object>();
  static readonly Dictionary<string,Bitmap> welcome = new Dictionary<string,Bitmap>();
  static readonly Dictionary<string,Rectangle> welcomeArt = new Dictionary<string,Rectangle>();
  static bool Owned(IntPtr h,int pid) {
    int n; return GetWindowThreadProcessId(h,out n)!=0 && n==pid && IsWindowVisible(h);
  }
  static string Class(IntPtr h) {
    var b=new StringBuilder(128); GetClassName(h,b,b.Capacity); return b.ToString();
  }
  static string Text(IntPtr h,int index=-1) {
    var b=new StringBuilder(2048); IntPtr result;
    SendMessageTimeout(h,index<0?13u:0x148u,(IntPtr)(index<0?b.Capacity:index),b,2,1500,out result);
    return b.ToString();
  }
  static List<IntPtr> List(IntPtr desk,IntPtr parent,int pid) {
    var result=new List<IntPtr>();
    Visitor visit=(w,d)=>{ if(Owned(w,pid))result.Add(w);return true; };
    if(parent==IntPtr.Zero)EnumDesktopWindows(desk,visit,IntPtr.Zero);
    else EnumChildWindows(parent,visit,IntPtr.Zero);
    return result;
  }
  static Bitmap Snapshot(IntPtr h,int pid) {
    Rect r;
    if(!Owned(h,pid)||!GetWindowRect(h,out r))throw new Exception("Lost setup window");
    int w=r.r-r.l,y=r.b-r.t;
    if(w<160 || y<80 || w>3500 || y>2500)throw new Exception("Invalid dialog bounds");
    var b=new Bitmap(w,y,PixelFormat.Format24bppRgb);
    try {
      using(var g=Graphics.FromImage(b)){
        IntPtr dc=g.GetHdc();
        try{if(!PrintWindow(h,dc,2))throw new Exception("No setup frame");}
        finally{g.ReleaseHdc(dc);}
      }
    } catch { b.Dispose(); throw; }
    return b;
  }
  static Rectangle Bounds(IntPtr window,IntPtr control) {
    Rect w,c;
    if(control==IntPtr.Zero||!GetWindowRect(window,out w)||!GetWindowRect(control,out c))return Rectangle.Empty;
    return new Rectangle(c.l-w.l,c.t-w.t,c.r-c.l,c.b-c.t);
  }
  static bool Inked(Bitmap b,Rectangle r) {
    r.Intersect(new Rectangle(Point.Empty,b.Size));
    if(r.IsEmpty)return false;
    var px=Pixels(b,r);
    for(int i=0;i<px.Length;i+=3)if(Math.Max(px[i],Math.Max(px[i+1],px[i+2]))<=100)return true;
    return false;
  }
  // A page counts as painted once a known label, never the art under test,
  // shows its text. Then keep the first of two identical frames.
  static Bitmap Capture(IntPtr h,int pid,string path,Rectangle label) {
    Bitmap last=null;
    try {
      for(int i=0;i<30;i++){
        Thread.Sleep(i==0?240:200);
        var next=Snapshot(h,pid);
        if(!label.IsEmpty&&!Inked(next,label)){
          next.Dispose();
          if(last!=null)last.Dispose();
          last=null;
          continue;
        }
        if(last!=null&&last.Size==next.Size&&Differing(Pixels(last,new Rectangle(Point.Empty,last.Size)),Pixels(next,new Rectangle(Point.Empty,next.Size)))==0){
          next.Dispose();
          last.Save(path,ImageFormat.Png);
          Console.WriteLine("{0} {1}x{2}, DPI {3}",Path.GetFileName(path),last.Width,last.Height,GetDpiForWindow(h));
          var settled=last;
          last=null;
          return settled;
        }
        if(last!=null)last.Dispose();
        last=next;
      }
    } finally { if(last!=null)last.Dispose(); }
    throw new Exception("Setup page did not settle: "+Path.GetFileName(path));
  }
  // When the sections finish NSIS enables Next, disables Cancel and writes
  // its status line (1006). A full phase counter alone is insufficient.
  static bool Completed(IntPtr window,List<IntPtr> children) {
    return IsWindowEnabled(GetDlgItem(window,1))&&!IsWindowEnabled(GetDlgItem(window,2))&&
      children.Exists(w=>GetDlgCtrlID(w)==1006&&Class(w)=="Static"&&Text(w).Length>0);
  }
  // MUI draws the wizard and header art in a visible SS_BITMAP static that
  // it resizes to the aspect-fitted image. Return its window-relative bounds.
  static Rectangle Art(IntPtr desk,IntPtr window,int pid) {
    var found=new List<Rectangle>();
    foreach(var h in List(desk,window,pid)){
      if(!string.Equals(Class(h),"Static",StringComparison.OrdinalIgnoreCase)||(GetWindowLong(h,-16)&0x1F)!=0xE)continue;
      IntPtr image;
      if(SendMessageTimeoutP(h,0x173,IntPtr.Zero,IntPtr.Zero,2,1500,out image)==IntPtr.Zero||image==IntPtr.Zero)continue;
      var r=Bounds(window,h);
      if(!r.IsEmpty)found.Add(r);
    }
    return found.Count==1?found[0]:Rectangle.Empty;
  }
  static byte[] Pixels(Bitmap b,Rectangle r) {
    var data=b.LockBits(r,ImageLockMode.ReadOnly,PixelFormat.Format24bppRgb);
    try {
      var bytes=new byte[r.Width*r.Height*3];
      for(int y=0;y<r.Height;y++)Marshal.Copy(data.Scan0+y*data.Stride,bytes,y*r.Width*3,r.Width*3);
      return bytes;
    } finally { b.UnlockBits(data); }
  }
  // The signature occupies the top band above the live stage labels. Measure
  // the two original Studio outlines separately from the low bar and point.
  static Rectangle Signature(Rectangle r) {
    return new Rectangle(r.X,r.Y,r.Width,r.Height*28/100);
  }
  static Dictionary<string,object> Measure(Bitmap b,Rectangle r,bool strike=true) {
    if(r.Width<40||r.Height<20||r.X<0||r.Y<0||r.Right>b.Width||r.Bottom>b.Height)throw new Exception("Art outside the dialog");
    if(strike&&(r.Width<b.Width*.22||r.Width>b.Width*.44||r.Height<b.Height*.60||r.X>b.Width*.06||
       Math.Abs(r.Width/(double)r.Height-492.0/942)>.015))throw new Exception("Misaligned or distorted Strike rail");
    var band=strike?Signature(r):r;
    var px=Pixels(b,band);
    int paper=0,ink=0,chroma=0,left=r.Width,top=r.Height,right=-1,bottom=-1;
    int low=0,point=0,end=-1;
    for(int y=0;y<band.Height;y++)for(int x=0;x<r.Width;x++){
      int i=3*(y*r.Width+x);
      int hi=Math.Max(px[i],Math.Max(px[i+1],px[i+2])),lo=Math.Min(px[i],Math.Min(px[i+1],px[i+2]));
      chroma=Math.Max(chroma,hi-lo);
      if(strike?hi<=20:lo>=235)paper++;
      if(strike?lo<195:hi>60)continue;
      if(strike&&x*492>=273*r.Width) {
        end=Math.Max(end,x);
        if(x*492<338*r.Width&&y*942>=170*r.Height)low++;
        if(x*492>=338*r.Width&&y*942>=100*r.Height&&y*942<=205*r.Height)point++;
        continue;
      }
      ink++;
      left=Math.Min(left,x);right=Math.Max(right,x);top=Math.Min(top,y);bottom=Math.Max(bottom,y);
    }
    double area=(double)band.Width*band.Height;
    var m=new Dictionary<string,object>();
    m["width"]=r.Width;m["height"]=r.Height;
    m["paper"]=Math.Round(paper/area,4);m["ink"]=Math.Round(ink/area,4);m["chroma"]=chroma;
    if(ink==0)throw new Exception("Missing Studio mark");
    if(strike){
      double width=(end-left+1)/(double)r.Width,center=(end+left+1)/2.0/r.Width;
      if(low<area*.005||point<area*.015||Math.Abs(width-354.0/492)>.03||Math.Abs(center-.5)>.02)
        throw new Exception("Missing or shifted Strike punctuation");
      m["signatureWidth"]=width;m["signatureCenter"]=center;m["lowBar"]=low;m["point"]=point;
    }
    m["margins"]=new[]{left,top,r.Width-1-right,band.Height-1-bottom};
    m["inkWidth"]=Math.Round((right-left+1)/(double)r.Width,4);
    m["aspect"]=Math.Round((right-left+1)/(double)(bottom-top+1),4);
    m["center"]=new[]{Math.Round((left+right+1)/2.0/r.Width,4),Math.Round((top+bottom+1)/2.0/r.Height,4)};
    return m;
  }
  static int Differing(byte[] a,byte[] b) {
    if(a.Length!=b.Length)return -1;
    int n=0;
    for(int i=0;i<a.Length;i+=3)
      if(Math.Abs(a[i]-b[i])>8||Math.Abs(a[i+1]-b[i+1])>8||Math.Abs(a[i+2]-b[i+2])>8)n++;
    return n;
  }
  static IntPtr Control(List<IntPtr> children,int id) {
    return children.Find(w=>GetDlgCtrlID(w)==id);
  }
  static void Rail(List<IntPtr> children,IntPtr window,Rectangle art,int active) {
    int bottom=Signature(art).Bottom;
    for(int i=1;i<=3;i++){
      var label=Control(children,1700+i);
      var row=Bounds(window,label);
      if(label==IntPtr.Zero||!art.Contains(row)||row.Top<bottom||row.Width<art.Width*.72||
         Math.Abs(row.Left+row.Right-art.Left-art.Right)>4||
         !Text(label).TrimStart().StartsWith("0"+i+(active==i?"_":" ")))
        throw new Exception("Missing, displaced or stale stage "+i);
      bottom=row.Bottom;
    }
  }
  static int ReadBar(IntPtr bar,uint message) {
    IntPtr value;
    if(SendMessageTimeoutP(bar,message,IntPtr.Zero,IntPtr.Zero,2,1500,out value)==IntPtr.Zero)
      throw new Exception("Unreadable progress bar");
    return value.ToInt32();
  }
  static double Linear(byte channel){
    double v=channel/255.0;
    return v<=.04045?v/12.92:Math.Pow((v+.055)/1.055,2.4);
  }
  static double Brightness(Color color) {
    return .2126*Linear(color.R)+.7152*Linear(color.G)+.0722*Linear(color.B);
  }
  static bool Near(Color a,Color b) {
    return Math.Abs(a.R-b.R)<=24&&Math.Abs(a.G-b.G)<=24&&Math.Abs(a.B-b.B)<=24;
  }
  // Exercise the visible fill, range and separate text on each held sample.
  // WM_USER messages here carry only integers, never remote process pointers.
  static Dictionary<string,object> Frame(IntPtr hwnd,int pid,List<IntPtr> children,Rectangle art,
      string path,string lang,int phase,int done,int total,bool large,ref Color fill,ref Color track) {
    var bar=Control(children,1711);var heading=Control(children,1712);
    var count=Control(children,1713);var unit=Control(children,1714);var hint=Control(children,1715);
    if(bar==IntPtr.Zero||Class(bar)!="msctls_progress32"||Control(children,1004)!=IntPtr.Zero||
       Control(children,1037)!=IntPtr.Zero||Control(children,1006)==IntPtr.Zero||
       (Control(children,1027)==IntPtr.Zero&&Control(children,1016)==IntPtr.Zero))
      throw new Exception("Missing native log, competing header or missing dedicated bar");
    string[] titles=lang=="en"?new[]{"Copying files","Verifying files","Finishing installation"}:
      new[]{"\u6b63\u5728\u590d\u5236\u6587\u4ef6","\u6b63\u5728\u9a8c\u8bc1\u6587\u4ef6","\u6b63\u5728\u5b8c\u6210\u5b89\u88c5"};
    Rail(children,hwnd,art,phase);
    var r=Bounds(hwnd,bar);
    int bottom=art.Top;
    foreach(var handle in new[]{heading,count,unit,bar,hint,Control(children,1006)}){
      var box=Bounds(hwnd,handle);
      if(box.IsEmpty||box.Left<=art.Right||Math.Abs(box.Left-r.Left)>2||box.Top<bottom||box.Bottom>art.Bottom)
        throw new Exception("Working page controls overlap or are misaligned");
      bottom=box.Bottom;
    }
    using(var shot=Capture(hwnd,pid,path,Bounds(hwnd,count))){
      if(Text(heading)!=titles[phase-1]||Text(count)!=done+" / "+total||Text(unit).Length==0||
         Text(hint).Length==0||Text(hint).Contains("48 MiB")!=large||
         ReadBar(bar,0x407)!=total||ReadBar(bar,0x408)!=done)
        throw new Exception("Stale or misleading phase values");
      if(r.Width<(shot.Width-art.Width)*.68||r.Right>=shot.Width||r.Height<art.Height*.045||
         !Inked(shot,Bounds(hwnd,heading))||!Inked(shot,Bounds(hwnd,hint)))
        throw new Exception("Working page bar or text is too small or blank");
      var mode=new Contrast();mode.size=Marshal.SizeOf(mode);
      if(!SystemParametersInfoW(0x42,mode.size,ref mode,0))throw new Exception("Cannot identify contrast mode");
      bool highContrast=(mode.flags&1)!=0;
      // On the first partial frame sample both real colours. Keep that pair
      // through the full frame too, even if the system reverses light/dark.
      if(phase==1){
        fill=shot.GetPixel(r.Left+r.Width/10,r.Top+r.Height/2);
        track=shot.GetPixel(r.Right-r.Width/10,r.Top+r.Height/2);
      }
      double a=Brightness(fill),b=Brightness(track);
      double contrast=(Math.Max(a,b)+.05)/(Math.Min(a,b)+.05);
      if(contrast<3||(!highContrast&&(!Near(fill,Color.Black)||!Near(track,Color.FromArgb(214,214,214)))))
        throw new Exception("Unexpected progress colours or insufficient contrast");
      int filled=0,remaining=0;
      for(int x=r.Left+3;x<r.Right-3;x++){
        var pixel=shot.GetPixel(x,r.Top+r.Height/2);
        if(Near(pixel,fill))filled++;
        else if(Near(pixel,track))remaining++;
      }
      double fraction=filled/(double)(r.Width-6);
      if(filled+remaining<(r.Width-6)*.95||Math.Abs(fraction-done/(double)total)>.06)
        throw new Exception("Wrong visible fill or low contrast");
      var evidence=Measure(shot,art);
      evidence["phase"]=phase;evidence["count"]=done;evidence["total"]=total;
      evidence["barWidth"]=r.Width;evidence["barHeight"]=r.Height;
      evidence["highContrast"]=highContrast;evidence["contrast"]=Math.Round(contrast,2);
      evidence["fill"]=Math.Round(fraction,4);evidence["large"]=large;
      return evidence;
    }
  }
  // MUI unpacks both installer bitmaps to the setup's plug-in folder at GUI
  // start, before any page needs them. Read them there; NSIS removes it.
  static string[] Plugins(string root) {
    var found=new List<string>();
    foreach(var d in Directory.GetDirectories(root,"ns*.tmp"))
      if((File.GetAttributes(d)&FileAttributes.ReparsePoint)==0 &&
         File.Exists(Path.Combine(d,"modern-wizard.bmp"))&&File.Exists(Path.Combine(d,"modern-header.bmp")))found.Add(d);
    return found.ToArray();
  }
  static string Sha(string file) {
    using(var hash=System.Security.Cryptography.SHA256.Create())
    using(var data=File.OpenRead(file))
      return BitConverter.ToString(hash.ComputeHash(data)).Replace("-","").ToLowerInvariant();
  }
  static void Next(IntPtr window) {
    PostMessage(window,0x111,(IntPtr)1,GetDlgItem(window,1));
  }
  static void Inspect(IntPtr desktop,string name,string setup,string dir,string temporary,string lang,bool surrogate,string root){
    var si=new Startup();si.size=Marshal.SizeOf(si);si.desktop=name;
    if(Directory.GetFileSystemEntries(root).Length!=0)throw new Exception("Expected empty NSIS scratch folder");
    var command=new StringBuilder("\""+setup+"\" /D="+temporary);
    Info info;
    if(!CreateProcess(setup,command,IntPtr.Zero,IntPtr.Zero,false,0,IntPtr.Zero,temporary,ref si,out info))
      throw new Win32Exception();
    CloseHandle(info.thread);
    var pages=new Dictionary<string,object>();
    string prefix=surrogate?"surrogate-":"setup-";
    // Only the kernel handle returned by CreateProcess identifies this launch.
    {
      try {
        string stage="language";
        int sample=0;
        Color fill=Color.Empty,track=Color.Empty;
        var elapsed=Stopwatch.StartNew();
        while(elapsed.ElapsedMilliseconds<60000 && !Exited(info.process,0)) {
          Thread.Sleep(120);
          foreach(var hwnd in List(desktop,IntPtr.Zero,info.pid)){
            if(Class(hwnd)!="#32770")continue;
            if(stage=="cancel"){
              var yes=GetDlgItem(hwnd,6);var no=GetDlgItem(hwnd,7);
              if(Owned(yes,info.pid)&&Owned(no,info.pid))PostMessage(yes,0xf5,IntPtr.Zero,IntPtr.Zero);
              continue;
            }
            var children=List(desktop,hwnd,info.pid);
            if(stage=="language") {
              var combo=children.Find(w=>Class(w)=="ComboBox");
              if(combo==IntPtr.Zero)continue;
              var ok=GetDlgItem(hwnd,1);
              if(!Owned(ok,info.pid)||Class(ok)!="Button") throw new Exception("No language button");
              if(2!=(int)SendMessageW(combo,0x146,IntPtr.Zero,IntPtr.Zero))throw new Exception("Check language count");
              string first=Text(combo,0),second=Text(combo,1);
              if((first=="English")== (second=="English")) throw new Exception("Cannot identify the English entry");
              int idx=(first=="English")== (lang=="en")?0:1;
              if((int)SendMessageW(combo,0x14e,(IntPtr)idx,IntPtr.Zero)!=idx) throw new Exception("Cannot select language");
              if(!surrogate)Capture(hwnd,info.pid,Path.Combine(dir,"setup-language-"+lang+".png"),Rectangle.Empty).Dispose();
              stage="welcome";
              PostMessage(ok,0xf5,IntPtr.Zero,IntPtr.Zero);
              break;
            }
            if(!Text(hwnd).Contains("AG_>"))continue;
            bool progress=children.Exists(w=>Class(w)=="msctls_progress32");
            var box=children.Find(w=>Class(w)=="Button"&&(GetWindowLong(w,-16)&0xF)==3);
            var art=Art(desktop,hwnd,info.pid);
            if(stage=="welcome") {
              string welcomeTitle=lang=="en"?"Install AG_>":new string(new[]{(char)0x5b89,(char)0x88c5})+" AG_>";
              var title=children.Find(w=>Class(w)=="Static"&&Text(w).Contains(welcomeTitle));
              if(title==IntPtr.Zero||art.IsEmpty||progress||box!=IntPtr.Zero)continue;
              var shot=Capture(hwnd,info.pid,Path.Combine(dir,prefix+"welcome-"+lang+".png"),Bounds(hwnd,title));
              Rail(children,hwnd,art,0);
              pages["welcome"]=Measure(shot,art);
              var folders=Plugins(root);
              if(folders.Length!=1)throw new Exception("Cannot identify the setup plug-in folder");
              var plugins=folders[0];
              var embedded=new Dictionary<string,object>();
              embedded["wizard"]=Sha(Path.Combine(plugins,"modern-wizard.bmp"));
              var header=Path.Combine(plugins,"modern-header.bmp");
              embedded["header"]=Sha(header);
              // The standard header still ships for removal. Check the real
              // resource here, without claiming it is visible on InstFiles.
              using(var bitmap=new Bitmap(header))
                pages["header"]=Measure(bitmap,new Rectangle(Point.Empty,bitmap.Size),false);
              pages["embedded"]=embedded;
              if(!surrogate){
                IntPtr icon;
                if(SendMessageTimeoutP(hwnd,0x7F,(IntPtr)1,IntPtr.Zero,2,1500,out icon)==IntPtr.Zero||icon==IntPtr.Zero)
                  icon=GetClassLongPtr(hwnd,-14);
                pages["windowIcon"]=AGIconPixels.Inspect(icon,Light,Dark,Path.Combine(dir,"setup-window-icon-"+lang+".png"));
                welcome[lang]=shot;
                welcomeArt[lang]=art;
                stage="cancel";
                PostMessage(hwnd,0x10,IntPtr.Zero,IntPtr.Zero);
              } else {
                // The same dialog, text and art as the candidate's welcome page.
                pages["pageArea"]=shot.Width*shot.Height;
                pages["candidatePixels"]=shot.Width==welcome[lang].Width&&shot.Height==welcome[lang].Height
                  ?Differing(Pixels(shot,new Rectangle(0,0,shot.Width,shot.Height)),Pixels(welcome[lang],new Rectangle(0,0,shot.Width,shot.Height))):-1;
                pages["candidateArt"]=art==welcomeArt[lang]?Differing(Pixels(shot,art),Pixels(welcome[lang],art)):-1;
                shot.Dispose();
                stage="progress";
                Next(hwnd);
              }
              break;
            }
            if(stage=="progress") {
              if(!surrogate||!progress||art.IsEmpty)continue;
              var count=Control(children,1713);
              if(count==IntPtr.Zero)continue;
              string key=new[]{"copy","verify-large","verify-later","release","progress"}[sample];
              int done=new[]{2,1,4,2,3}[sample],total=sample<3?5:3;
              if(Text(count)!=done+" / "+total)continue;
              bool complete=Completed(hwnd,children);
              if(sample==4&&!complete)continue;
              if(sample<4&&complete)throw new Exception("Premature completion");
              pages[key]=Frame(hwnd,info.pid,children,art,Path.Combine(dir,prefix+key+"-"+lang+".png"),
                lang,new[]{1,2,2,3,3}[sample],done,total,sample==1,ref fill,ref track);
              if(++sample<5)break;
              stage="finish";
              Next(hwnd);
              break;
            }
            if(stage=="finish") {
              var heading=children.Find(w=>Class(w)=="Static"&&Text(w).Contains("AG_>"));
              if(progress||art.IsEmpty||box==IntPtr.Zero||heading==IntPtr.Zero)continue;
              if((int)SendMessageW(box,0xF0,IntPtr.Zero,IntPtr.Zero)!=0)throw new Exception("Run must stay unchecked");
              Rail(children,hwnd,art,3);
              using(var shot=Capture(hwnd,info.pid,Path.Combine(dir,prefix+"finish-"+lang+".png"),Bounds(hwnd,heading))){
                pages["finish"]=Measure(shot,art);
                pages["candidateArtFinish"]=art==welcomeArt[lang]
                  ?Differing(Pixels(shot,Signature(art)),Pixels(welcome[lang],Signature(art))):-1;
              }
              stage="done";
              Next(hwnd);
              break;
            }
          }
        }
        if(!Exited(info.process,0)||stage!=(surrogate?"done":"cancel"))
          throw new Exception("Missing setup pages, language="+lang+" stage="+stage+" surrogate="+surrogate);
        uint code;
        if(surrogate&&(!GetExitCodeProcess(info.process,out code)||code!=0))throw new Exception("Surrogate did not finish cleanly");
        if(Directory.GetFileSystemEntries(temporary).Length!=0)throw new Exception("Unexpected installation");
      } finally {
        try {
          if(!Exited(info.process,5000))throw new Exception("Setup exit unconfirmed; leaving scratch intact");
        } finally { CloseHandle(info.process); }
        // A cancelled setup may leave files. Never remove a shared NSIS folder
        // or follow a link. This run's freshly created root is the only scope.
        foreach(var folder in Plugins(root)){
          foreach(var file in Directory.GetFiles(folder))
            if((File.GetAttributes(file)&FileAttributes.ReparsePoint)==0)File.Delete(file);
          Directory.Delete(folder,false);
        }
      }
    }
    (surrogate?Surrogate:Candidate)[lang]=pages;
  }
  public static void Run(string setup,string surrogate,string dir,string temporary,string target){
    string root=Path.Combine(Path.GetDirectoryName(target),"nsis");
    if(!String.Equals(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar),root,StringComparison.OrdinalIgnoreCase)
       || (File.GetAttributes(root)&FileAttributes.ReparsePoint)!=0)
      throw new Exception("NSIS preview must run in its own temporary folder");
    string name="AG-Setup-Test-"+Guid.NewGuid().ToString("N");
    var desk=CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0x00c3,IntPtr.Zero);
    if(desk==IntPtr.Zero)throw new Win32Exception();
    try{
      Exception result=null;
      var t=new Thread(()=>{
        var old=GetThreadDesktop(GetCurrentThreadId());
        try{
          if(!SetThreadDesktop(desk))throw new Win32Exception();
          SetThreadDpiAwarenessContext(new IntPtr(-4));
          foreach(string lang in new[]{"en","zh"})Inspect(desk,name,setup,dir,temporary,lang,false,root);
          foreach(string lang in new[]{"en","zh"})Inspect(desk,name,surrogate,dir,target,lang,true,root);
        }catch(Exception e){result=e;}finally{SetThreadDesktop(old);}
      });
      t.Start();t.Join();if(result!=null)throw result;
    }finally{
      CloseDesktop(desk);
      foreach(var shot in welcome.Values)shot.Dispose();
    }
  }
}
"@ + $AGIconPixelsSource)

# Derive the surrogate from the reviewed script. Keep the header, languages,
# pages and .onInit; drop both sections and the uninstaller pages; wait on
# the completed progress page. Besides the temporary plug-in folder that any
# NSIS dialog uses, as the candidate does above, it writes no files or settings.
$source = Join-Path $desktop 'scripts\setup.nsi'
$layout = Join-Path $desktop 'scripts\setup-layout.nsh'
$phase = Join-Path $desktop 'scripts\setup-phase.nsh'
$layoutLines = [IO.File]::ReadAllText($layout, [Text.Encoding]::UTF8) -split '\r?\n'
$phaseLines = [IO.File]::ReadAllText($phase, [Text.Encoding]::UTF8) -split '\r?\n'
$layoutInclude = '!include "${__FILEDIR__}\setup-layout.nsh"'
$lines = [IO.File]::ReadAllText($source, [Text.Encoding]::UTF8) -split '\r?\n'
$sections = @(0..($lines.Count - 1) | Where-Object { $lines[$_] -match '^Section(\s|$)' })
if ($sections.Count -ne 2 -or $lines[$sections[0]] -ne 'Section' -or $lines[$sections[1]] -ne 'Section "Uninstall"') {
  throw 'Review setup.nsi sections before deriving the surrogate'
}
$kept = @($lines[0..($sections[0] - 1)] | Where-Object { $_ -notmatch '^!insertmacro MUI_UNPAGE_' })
foreach ($line in '!define MUI_WELCOMEFINISHPAGE_BITMAP "${AGWIZARD}"', '!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH "AspectFitHeight"',
  '!define MUI_HEADERIMAGE_BITMAP "${AGHEADER}"', '!define MUI_HEADERIMAGE_BITMAP_STRETCH "AspectFitHeight"', '!define MUI_ICON "${AGICON}"',
  '!insertmacro MUI_PAGE_WELCOME', '!insertmacro MUI_PAGE_INSTFILES', '!insertmacro MUI_PAGE_FINISH', '!define MUI_FINISHPAGE_RUN_NOTCHECKED', $layoutInclude) {
  if (@($kept | Where-Object { $_ -eq $line }).Count -ne 1) { throw "Review setup.nsi: $line" }
}
# The uninstaller shows only header pages, which reuse the installer header.
if ((@($lines | Where-Object { $_ -match '^!insertmacro MUI_UNPAGE_' }) -join '|') -ne
    '!insertmacro MUI_UNPAGE_CONFIRM|!insertmacro MUI_UNPAGE_INSTFILES' -or
    @($lines | Where-Object { $_ -match '^!define MUI_(HEADERIMAGE_UNBITMAP|UNWELCOMEFINISHPAGE_BITMAP)' }).Count) {
  throw 'Review the uninstaller pages and art'
}
foreach ($line in ($layoutLines + $phaseLines)) {
  if ($line -match '^\s*!(?:include|system|execute|appendfile|packhdr)\b' -or
      ($line -match '^\s*\w+::' -and $line -notmatch '^\s*System::(?:Alloc 16$|Free \$2$|Call ''(?:\*\$2|user32::(?:CreateWindowExW|GetClientRect|SystemParametersInfoW|SetWindowPos|LoadImageW)|gdi32::(?:DeleteObject|CreateFontW)|uxtheme::SetWindowTheme)\()')) {
    throw 'Review new UI include or native operation before deriving the surrogate'
  }
}
$kept = @($kept | ForEach-Object { if ($_ -eq $layoutInclude) { $layoutLines } else { $_ } })
if (@(($kept + $phaseLines) | Where-Object { $_ -match '^\s*(File\w*|WriteUninstaller|CreateShortCut|WriteReg\w*|DeleteReg\w*|WriteINIStr|DeleteINI\w*|Delete|RMDir|SetOutPath|Exec\w*|Rename|CopyFiles|CreateDirectory)\b' }).Count) {
  throw 'The surrogate must not install anything'
}
# Only the surrogate holds frames. Feed the real presentation five synthetic
# file results, including a large second file during verification. No real
# install section, inventory, guard, file creation or hash work is copied.
$samples = @(
  'Section'
  '!define AG_FILE_TOTAL 5'
  foreach ($step in 'Prepare', 'Copy', 'Verify', 'Finalize', 'Register', 'Release', 'Complete') {
    "!define AG_PHASE $step"
    $phaseLines
    if ($step -in 'Copy', 'Verify') {
      foreach ($count in 0..5) {
        $large = if ($step -eq 'Verify' -and $count -eq 1) { 48 } else { 0 }
        "!insertmacro AGCheckpoint $count $large"
        if (($step -eq 'Copy' -and $count -eq 2) -or ($step -eq 'Verify' -and $count -in 1, 4)) {
          'Sleep 2500'
        }
      }
    }
    if ($step -eq 'Release') { 'Sleep 2500' }
  }
  'SectionEnd'
)
$surrogate = (($kept | ForEach-Object { if ($_ -eq '!insertmacro MUI_PAGE_FINISH') { '!define MUI_FINISHPAGE_NOAUTOCLOSE' }; $_ }) +
  $samples) -join "`r`n"
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('AG-Setup-Surrogate-' + [guid]::NewGuid().ToString('N'))
$temp = Join-Path ([IO.Path]::GetTempPath()) ('AG-Setup-Test-' + [guid]::NewGuid().ToString('N'))
foreach ($dir in $scratch, $temp) {
  if (Test-Path -LiteralPath $dir) { throw 'Unexpected directory' }
  [void][IO.Directory]::CreateDirectory($dir)
}
$work = Join-Path $scratch 'build'
$target = Join-Path $scratch 'target'
$nsisTemp = Join-Path $scratch 'nsis'
[void][IO.Directory]::CreateDirectory($work)
[void][IO.Directory]::CreateDirectory($target)
[void][IO.Directory]::CreateDirectory($nsisTemp)
$exe = Join-Path $work 'surrogate-setup.exe'
$previewPending = $false
try {
  $script = Join-Path $out 'surrogate-setup.nsi'
  [IO.File]::WriteAllText($script, $surrogate + "`r`n", (New-Object Text.UTF8Encoding $false))
  # Windows PowerShell turns native stderr into errors under Stop.
  $ErrorActionPreference = 'Continue'
  try {
    $log = & $compiler /NOCD /INPUTCHARSET UTF8 /V2 "/DOUTFILE=$exe" "/DVERSION=$version" "/DAGICON=$($art.icon)" `
      "/DAGWIZARD=$($art.wizard)" "/DAGHEADER=$($art.header)" $script 2>&1 | ForEach-Object { "$_" }
  } finally { $ErrorActionPreference = 'Stop' }
  if ($LASTEXITCODE -ne 0) { throw "Surrogate compile failed: $($log | Select-Object -Last 8)" }
  [SetupPreview]::Light = [AGIconPixels]::ReadIco($shipped)
  [SetupPreview]::Dark = [AGIconPixels]::ReadIco((Join-Path $base 'Windows\AG Desktop\resources\ag-dark.ico'))
  $savedTmp, $savedTemp = $env:TMP, $env:TEMP
  try {
    $env:TMP = $env:TEMP = $nsisTemp
    $previewPending = $true
    [SetupPreview]::Run($setup.FullName, $exe, $out, $temp, $target)
    $previewPending = $false
  } finally {
    $env:TMP = $savedTmp
    $env:TEMP = $savedTemp
  }
  if ($hash -ne (& $digest $setup.FullName)) { throw 'Setup changed' }
  # Independently measure Studio inside Strike and on the original header.
  $check = {
    param($m, [double[]]$want, [string]$label)
    $ok = $m.chroma -le 24 -and $m.paper -ge 0.7 -and $m.ink -ge 0.02 -and $m.ink -le 0.3 -and
      @($m.margins | Where-Object { $_ -lt 2 }).Count -eq 0 -and [Math]::Abs($m.aspect - 1.9753) -le 0.12 -and
      [Math]::Abs($m.inkWidth - $want[0]) -le 0.04 -and [Math]::Abs($m.center[0] - $want[1]) -le 0.04 -and
      [Math]::Abs($m.center[1] - $want[2]) -le 0.04
    if (!$ok) { throw "Unexpected installer art, $label $(ConvertTo-Json $m -Compress)" }
  }
  $staged = [ordered]@{ icon = (& $digest $art.icon); wizard = (& $digest $art.wizard); header = (& $digest $art.header) }
  $wizard = [double[]]@((197.53 / 492), ((69 + 197.53 / 2) / 492), (151 / 942))
  $header = [double[]]@((151 / 450), (316 / 450), (85.5 / 171))
  $candidate = [ordered]@{}
  $surrogates = [ordered]@{}
  foreach ($lang in 'en', 'zh') {
    $real = [SetupPreview]::Candidate[$lang]
    $copy = [SetupPreview]::Surrogate[$lang]
    # Both setups unpacked exactly the staged wizard and header bitmaps.
    foreach ($run in $real, $copy) {
      if ($run['embedded'].wizard -ne $staged.wizard -or $run['embedded'].header -ne $staged.header) {
        throw "Installer bitmaps differ from the staged art, $lang"
      }
    }
    & $check $real['welcome'] $wizard "welcome $lang"
    & $check $real['header'] $header "embedded header $lang"
    $icon = ConvertTo-AGIconRecord $real['windowIcon']
    if ($icon.cornerAlpha -ne 0 -or $icon.plate -le 225 -or [Math]::Max($icon.a, $icon.g) -ge 80 -or
      ($icon.exact -and ($icon.light.color + $icon.light.alpha + $icon.light.mask -ne 0 -or $icon.dark.color -eq 0))) {
      throw "Unexpected setup window icon $(ConvertTo-Json $icon -Compress)"
    }
    $candidate[$lang] = [ordered]@{ welcome = $real['welcome']; header = $real['header']; windowIcon = $icon; embedded = $real['embedded'] }
    & $check $copy['welcome'] $wizard "surrogate welcome $lang"
    & $check $copy['finish'] $wizard "surrogate finish $lang"
    & $check $copy['header'] $header "surrogate embedded header $lang"
    foreach ($key in 'copy', 'verify-large', 'verify-later', 'release', 'progress') {
      & $check $copy[$key] $wizard "surrogate $key $lang"
    }
    # Identical art pixels; at most 1% of the surrogate welcome page may differ.
    if ($copy['candidateArt'] -ne 0 -or $copy['candidateArtFinish'] -ne 0 -or $copy['candidatePixels'] -lt 0 -or
      $copy['candidatePixels'] -gt 0.01 * $copy['pageArea']) {
      throw "Surrogate differs from the candidate, $lang $(ConvertTo-Json ([ordered]@{ art = $copy['candidateArt']
        finish = $copy['candidateArtFinish']; page = $copy['candidatePixels']; area = $copy['pageArea'] }) -Compress)"
    }
    $surrogates[$lang] = $copy
  }
  [ordered]@{installerSHA256=$hash;languages=@('en','zh');welcome=$true;cancelledBeforeInstall=$true;desktopSwitched=$false;
    stagedArt=$staged;art=$candidate} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $out 'setup-welcome.json') -Encoding Ascii
  [ordered]@{surrogate=$true;installed=$false;desktopSwitched=$false;candidateSHA256=$hash
    setupScriptSHA256=(& $digest $source);surrogateScriptSHA256=(& $digest $script)
    layoutSHA256=(& $digest $layout);phaseSHA256=(& $digest $phase);syntheticFiles=5
    changes=@('display-only checkpoints with held samples','no uninstaller pages or section','MUI_FINISHPAGE_NOAUTOCLOSE')
    art=$staged;pages=$surrogates} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $out 'setup-surrogate.json') -Encoding Ascii
} finally {
  if (!$previewPending) {
    [IO.Directory]::Delete($temp,$false)
    [IO.File]::Delete($exe)
    [IO.Directory]::Delete($work,$false)
    [IO.Directory]::Delete($nsisTemp,$false)
    [IO.Directory]::Delete($target,$false)
    [IO.Directory]::Delete($scratch,$false)
  }
}
