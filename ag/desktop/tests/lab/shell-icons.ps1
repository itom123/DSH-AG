# Read only the new, disposable installation. Never look for a window by
# title alone. The login screen runs with a separate --user-data-dir.
param([Parameter(Mandatory=$true)][int]$ApplicationId)
$ErrorActionPreference = 'Stop'
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Unexpected version' }
$base = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\..\..\output\AG-Desktop-$version"))
$out = Join-Path $base 'evidence'
$app = Get-Process -Id $ApplicationId
$path = $app.Path
$dir = Split-Path -LiteralPath $path
$temp = Split-Path -LiteralPath $dir
if ([IO.Path]::GetFullPath($path) -ne (Join-Path $temp 'payload\AG Desktop.exe') -or
    [IO.Path]::GetFileName($temp) -notmatch '^AG-Install-[a-zA-Z0-9]+$' -or
    [IO.Path]::GetDirectoryName($temp) -ne [IO.Path]::GetTempPath().TrimEnd('\')) { throw 'Wrong installation' }
$cmd = (Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$ApplicationId" -Property CommandLine).CommandLine
$profile = Join-Path $temp 'private'
if ($cmd -notmatch ([regex]::Escape("--user-data-dir=$profile") + '(?:"|\s|$)')) { throw 'Missing isolated profile' }
$metadata=[Diagnostics.FileVersionInfo]::GetVersionInfo($path)
if ($metadata.ProductName -cne 'AG_>' -or $metadata.FileDescription -cne 'AG_>' -or
    $metadata.FileVersion -ne "$version.0") { throw 'Unexpected file metadata' }
$shortcut = Join-Path $temp 'AG Desktop.lnk'
$wsh = New-Object -ComObject WScript.Shell
if (!(Test-Path -LiteralPath $shortcut -PathType Leaf)) { throw 'Missing shortcut' }
$link = $wsh.CreateShortcut($shortcut)
if ($link.TargetPath -ne $path -or $link.Arguments -ne '' -or $link.Description -ne 'AG_>' -or
    ($link.IconLocation -split ',')[0] -ne $path) {
  throw "Incorrect Shell Link. Target $( $link.TargetPath -eq $path ), args $( $link.Arguments -eq '' ), description $( $link.Description -eq 'AG_>' ), icon $(( $link.IconLocation -split ',' )[0] -eq $path)"
}
. (Join-Path $PSScriptRoot 'icon-pixels.ps1')
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition (@"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
public static class InstallIcons {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct FileInfo {
    public IntPtr icon; public int index; public uint attrs;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string display;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=80)] public string type;
  }
  [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SHGetFileInfo(string p,uint attrs,out FileInfo info,uint size,uint flags);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint message,IntPtr w,IntPtr l,uint flags,uint time,out IntPtr result);
  delegate bool WindowProc(IntPtr h,IntPtr value);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowProc fn,IntPtr value);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,System.Text.StringBuilder text,int limit);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,System.Text.StringBuilder text,int limit);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetClassLongPtr(IntPtr h,int index);
  // WindowsHide can leave MainWindowHandle unset. Examine only this new
  // process's top-level Chromium widgets, even when Explorer hides them.
  public static IntPtr Find(int pid,string wanted) {
    int count=0;
    for(int i=0;i<40;i++){
      IntPtr match=IntPtr.Zero;
      count=0;
      EnumWindows((h,unused)=>{
        int owner;
        if(GetWindowThreadProcessId(h,out owner)==0||owner!=pid)return true;
        var name=new System.Text.StringBuilder(128);
        GetClassName(h,name,name.Capacity);
        if(!name.ToString().StartsWith("Chrome_WidgetWin_"))return true;
        count++;
        var text=new System.Text.StringBuilder(256);
        GetWindowText(h,text,text.Capacity);
        if(text.ToString()!=wanted)return true;
        match=h;
        return false;
      },IntPtr.Zero);
      if(match!=IntPtr.Zero)return match;
      System.Threading.Thread.Sleep(100);
    }
    throw new Exception("No exact AG_> title in "+count+" installer-owned app widgets");
  }
  // The image list icon of a .lnk carries the shell's link arrow in its
  // lower-left corner; smoke.mjs compares the target art outside it.
  public static AGIconPixels.Sample Inspect(string file,bool small,string dest,
      Dictionary<int,AGIconPixels.Layer> light,Dictionary<int,AGIconPixels.Layer> dark) {
    FileInfo info;
    if(SHGetFileInfo(file,0,out info,(uint)Marshal.SizeOf(typeof(FileInfo)),0x100u+(small?1u:0u))==IntPtr.Zero)
      throw new Exception("Shell lookup failed");
    try {return AGIconPixels.Inspect(info.icon,light,dark,dest);} finally{ DestroyIcon(info.icon); }
  }
  // WM_GETICON returns a borrowed handle. Never destroy it.
  public static AGIconPixels.Sample Window(IntPtr h,int expected,bool small,string dest,
      Dictionary<int,AGIconPixels.Layer> light,Dictionary<int,AGIconPixels.Layer> dark){
    int pid;
    if(GetWindowThreadProcessId(h,out pid)==0||pid!=expected)throw new Exception("Window changed");
    IntPtr icon;
    if(SendMessageTimeout(h,0x7f,(IntPtr)(small?0:1),IntPtr.Zero,2,2000,out icon)==IntPtr.Zero)
      throw new Exception("Window icon query timed out");
    if(icon==IntPtr.Zero)icon=GetClassLongPtr(h,small?-34:-14);
    return AGIconPixels.Inspect(icon,light,dark,dest);
  }
}
"@ + $AGIconPixelsSource)
$expectedTitle='AG_>'
$window=[InstallIcons]::Find($ApplicationId,$expectedTitle)
$files = [ordered]@{
  application=$path
  setup=(Join-Path $base "Windows\AG-Desktop-$version-win-x64-setup.exe")
  uninstall=(Join-Path $dir 'Uninstall.exe')
  shortcut=$shortcut
}
# smoke.mjs has already matched these installed copies to the staged build.
$light=[AGIconPixels]::ReadIco((Join-Path $dir 'resources\ag.ico'))
$dark=[AGIconPixels]::ReadIco((Join-Path $dir 'resources\ag-dark.ico'))
# Electron picks the window icon from the Windows (taskbar) mode, which is
# separate from the app mode. Read it only; a missing value means light.
$systemTheme=[Microsoft.Win32.Registry]::GetValue(
  'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize','SystemUsesLightTheme',1)
$stats=[ordered]@{}
$pixels=[ordered]@{}
foreach ($size in @('small','large')) {
  $small=$size -eq 'small'
  foreach ($item in $files.GetEnumerator()) {
    $key="shell-$($item.Key)-$size"
    $sample=[InstallIcons]::Inspect($item.Value,$small,(Join-Path $out "$key.png"),$light,$dark)
    $stats[$key]=$sample.Width
    $pixels[$key]=ConvertTo-AGIconRecord $sample
  }
  $key="shell-window-$size"
  $sample=[InstallIcons]::Window($window,$ApplicationId,$small,(Join-Path $out "$key.png"),$light,$dark)
  $stats[$key]=$sample.Width
  $pixels[$key]=ConvertTo-AGIconRecord $sample
}
[ordered]@{title=$expectedTitle;product=$metadata.ProductName;description=$link.Description;
  linkLocation='temporary';startMenuWritten=$false;taskbarCapture=$false;sizes=$stats;pixels=$pixels;
  systemLight=($systemTheme -ne 0)} |
  ConvertTo-Json -Depth 6 -Compress
