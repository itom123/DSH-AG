// Photographs every page of a setup on a private desktop that nobody sees.
// The setup is compiled from the real scripts, but this program also stands in
// for its helper: it reports progress and returns the exit code under test, and
// never touches a program folder. See installer-preview.mjs.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using AgSetup;

static class Preview {
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
  struct Startup {
    public int size;
    public string reserved,desktop,title;
    public int x,y,width,height,charsX,charsY,attributes,flags;
    public short show,extra;
    public IntPtr data,input,output,error;
  }
  [StructLayout(LayoutKind.Sequential)] struct Info { public IntPtr process,thread; public int pid,tid; }
  [StructLayout(LayoutKind.Sequential)] struct Box { public int left,top,right,bottom; }
  delegate bool Visitor(IntPtr window,IntPtr data);
  [DllImport("user32",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateDesktopW(string name,IntPtr a,IntPtr b,int flags,int access,IntPtr c);
  [DllImport("user32",SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desktop);
  [DllImport("user32")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32")] static extern bool EnumDesktopWindows(IntPtr desktop,Visitor visit,IntPtr data);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr window,Visitor visit,IntPtr data);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr window,out Box box);
  [DllImport("user32")] static extern bool PrintWindow(IntPtr window,IntPtr dc,int flags);
  [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr window,int id);
  [DllImport("user32")] static extern bool PostMessageW(IntPtr window,int message,IntPtr w,IntPtr l);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr window,StringBuilder text,int size);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr window,int message,IntPtr w,StringBuilder l,int flags,int time,out IntPtr result);
  [DllImport("user32")] static extern IntPtr SendMessageW(IntPtr window,int message,IntPtr w,IntPtr l);
  [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern bool CreateProcessW(string file,StringBuilder command,IntPtr a,IntPtr b,bool inherit,int flags,IntPtr environment,string folder,ref Startup startup,out Info info);
  [DllImport("kernel32")] static extern int WaitForSingleObject(IntPtr handle,int time);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr process,out int code);

  static readonly string Name="AG-Setup-Preview-"+Process.GetCurrentProcess().Id;
  static IntPtr desktop;
  static string folder;
  static EventWaitHandle gate;

  static void Check(bool ok,string what) { if (!ok) throw new Exception(what); }
  static List<IntPtr> Windows(IntPtr parent) {
    var found=new List<IntPtr>();
    Visitor visit=(window,_)=>{ if (IsWindowVisible(window)) found.Add(window); return true; };
    if (parent==IntPtr.Zero) EnumDesktopWindows(desktop,visit,IntPtr.Zero); else EnumChildWindows(parent,visit,IntPtr.Zero);
    return found;
  }
  static string Class(IntPtr window) { var text=new StringBuilder(64); GetClassNameW(window,text,64); return text.ToString(); }
  static string Text(IntPtr window) {
    var text=new StringBuilder(1024);
    IntPtr result;
    SendMessageTimeoutW(window,13,new IntPtr(text.Capacity),text,2,2000,out result);
    return text.ToString();
  }
  static string[] Shown(IntPtr window) { return Windows(window).Select(Text).Where(x=>x!="").ToArray(); }

  // The dialog on the private desktop that meets a condition.
  static IntPtr Find(string what,Func<IntPtr,bool> ready) {
    for(int waited=0;waited<20000;waited+=50) {
      foreach(var window in Windows(IntPtr.Zero)) if (Class(window)=="#32770" && ready(window)) return window;
      Thread.Sleep(50);
    }
    throw new Exception("No page: "+what+". Shown: "+String.Join(" | ",Windows(IntPtr.Zero).SelectMany(Shown)));
  }
  static IntPtr Showing(string text) { return Find(text,window=>Shown(window).Any(x=>x.Contains(text))); }
  static void Photograph(IntPtr window,string name) {
    Thread.Sleep(150);
    Box box;
    Check(GetWindowRect(window,out box),"no window");
    using(var image=new Bitmap(box.right-box.left,box.bottom-box.top,PixelFormat.Format24bppRgb)) {
      using(var canvas=Graphics.FromImage(image)) {
        var dc=canvas.GetHdc();
        try { Check(PrintWindow(window,dc,2),"no picture"); } finally { canvas.ReleaseHdc(dc); }
      }
      image.Save(Path.Combine(folder,name+".png"),ImageFormat.Png);
    }
  }
  static bool Inside(IntPtr window,IntPtr control) {
    Box outer,inner;
    return GetWindowRect(window,out outer) && GetWindowRect(control,out inner) && inner.left<outer.right && inner.top<outer.bottom;
  }
  static void Press(IntPtr window,int id) {
    var button=GetDlgItem(window,id);
    Check(button!=IntPtr.Zero && IsWindowVisible(button) && IsWindowEnabled(button),"button "+id);
    PostMessageW(button,0xF5,IntPtr.Zero,IntPtr.Zero);
  }
  static readonly List<IntPtr> started=new List<IntPtr>();
  [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr process,int code);
  static IntPtr Start(string file,string arguments) {
    var startup=new Startup { desktop=Name };
    startup.size=Marshal.SizeOf(startup);
    Info info;
    if (!CreateProcessW(file,new StringBuilder("\""+file+"\" "+arguments),IntPtr.Zero,IntPtr.Zero,false,0,IntPtr.Zero,folder,ref startup,out info)) throw new Win32Exception();
    started.Add(info.process);
    return info.process;
  }
  static void Ends(IntPtr process,int expected) {
    int code;
    Check(WaitForSingleObject(process,20000)==0 && GetExitCodeProcess(process,out code) && code==expected,"exit code");
  }

  static void Setup(string setup,string target,bool chinese,int code) {
    string name=(chinese?"zh":"en")+"-"+code+"-";
    Environment.SetEnvironmentVariable("AG_PREVIEW_CODE",code.ToString());
    gate.Reset();
    var process=Start(setup,"/D="+target);
    var window=Find("welcome",w=>IsWindowVisible(GetDlgItem(w,1)) && Shown(w).Any(x=>x=="简体中文" || x=="English"));
    if (Shown(window).Contains("English")!=chinese) {
      PostMessageW(Windows(window).First(w=>Text(w)==(chinese?"简体中文":"English")),0xF5,IntPtr.Zero,IntPtr.Zero);
      window=Showing(chinese?"English":"简体中文");
    }
    if (code==0) Photograph(window,name+"1-welcome");
    Press(window,1);
    window=Showing("60%");
    if (code==0) {
      Check(Shown(window).Contains(chinese?"请保持此窗口打开。":"Keep this window open."),"hint");
      Check(Text(GetDlgItem(window,2))==(chinese?"取消(&C)":"&Cancel"),"spoken name of Cancel: "+Text(GetDlgItem(window,2)));
      Photograph(window,name+"2-progress");
      gate.Set();
      window=Showing(chinese?"AG Desktop 已安装":"AG Desktop is ready");
      var run=Windows(window).First(w=>Class(w)=="Button" && Text(w).Contains("AG"));
      Check(SendMessageW(run,0xF0,IntPtr.Zero,IntPtr.Zero)==IntPtr.Zero,"opening the app is opt-in");
      Photograph(window,name+"3-finish");
      Press(window,1);
      Ends(process,0);
      return;
    }
    gate.Set();
    // The native message box has one button and no child pages.
    var message=Find("message",w=>w!=window && Windows(w).Count(c=>Class(c)=="Button")==1);
    Photograph(message,name+"message");
    PostMessageW(Windows(message).First(w=>Class(w)=="Button"),0xF5,IntPtr.Zero,IntPtr.Zero);
    window=Showing(chinese?"安装已停止":"Installation stopped");
    Photograph(window,name+"stopped");
    Check(Windows(window).Count(w=>Class(w)=="Button" && Inside(window,w))==1,"one button after a stop");
    Check(Text(GetDlgItem(window,2))==(chinese?"关闭(&C)":"&Close"),"spoken name of Close: "+Text(GetDlgItem(window,2)));
    Press(window,2);
    Ends(process,2);
  }
  static void Uninstall(string uninstaller) {
    Environment.SetEnvironmentVariable("AG_PREVIEW_CODE","0");
    gate.Reset();
    Start(uninstaller,"");
    var window=Find("confirm",w=>IsWindowVisible(GetDlgItem(w,1)) && IsWindowEnabled(GetDlgItem(w,1)));
    Photograph(window,"remove-1-confirm");
    Check(Text(GetDlgItem(window,2))=="&Cancel" || Text(GetDlgItem(window,2))=="取消(&C)","spoken name of Cancel on removal");
    Press(window,1);
    Func<IntPtr,IntPtr> bar=w=>Windows(w).FirstOrDefault(c=>Class(c)=="msctls_progress32");
    window=Find("removal progress",w=>bar(w)!=IntPtr.Zero && SendMessageW(bar(w),0x408,IntPtr.Zero,IntPtr.Zero).ToInt32()==18000);
    Photograph(window,"remove-2-progress");
    gate.Set();
    window=Find("removed",w=>IsWindowVisible(GetDlgItem(w,1)) && IsWindowEnabled(GetDlgItem(w,1)));
    Photograph(window,"remove-3-done");
    Press(window,1);
  }

  static int Pretend() {
    using(var meter=new SetupMeter()) {
      meter.Report(2,600);
      // Hold still until the page has been photographed.
      using(var gate=EventWaitHandle.OpenExisting(Environment.GetEnvironmentVariable("AG_PREVIEW_GATE"))) gate.WaitOne(20000);
      meter.Report(4,1000);
    }
    return Int32.Parse(Environment.GetEnvironmentVariable("AG_PREVIEW_CODE"));
  }

  // <setup> <uninstaller> <folder for pictures> <empty target folder> <en|zh|remove>
  static int Main(string[] args) {
    if (args[0]=="install" || args[0]=="remove") return Pretend();
    Exception failure=null;
    folder=args[2];
    gate=new EventWaitHandle(false,EventResetMode.ManualReset,Name);
    Environment.SetEnvironmentVariable("AG_PREVIEW_GATE",Name);
    desktop=CreateDesktopW(Name,IntPtr.Zero,IntPtr.Zero,0,0x10000000,IntPtr.Zero);
    if (desktop==IntPtr.Zero) throw new Win32Exception();
    var thread=new Thread(()=>{
      try {
        if (!SetThreadDesktop(desktop)) throw new Win32Exception();
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (args[4]=="remove") Uninstall(args[1]);
        else foreach(int code in new[]{0,2,3,4,5}) Setup(args[0],args[3],args[4]=="zh",code);
      } catch(Exception e) { failure=e; }
      foreach(var process in started) TerminateProcess(process,1);
    });
    thread.Start();
    thread.Join();
    CloseDesktop(desktop);
    Console.WriteLine(args[4]+" "+(failure==null ? "PASS" : failure.ToString()));
    return failure==null ? 0 : 1;
  }
}
