using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;

namespace AgSetup {
  // Only the measured, embedded catalogue decides which names are managed.
  // No manifest in an existing installation grants write or delete authority.
  internal sealed class Release {
    public readonly string Version;
    public string Uninstaller;
    public readonly Dictionary<string,string> Files =
      new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
    public Release(string version) {
      InstallFile.Require(Regex.IsMatch(version,@"^[0-9]+\.[0-9]+\.[0-9]+$"));
      Version=version;
    }
  }
  internal sealed class Catalog {
    internal const string Recovery = "Uninstall.exe";
    internal const string Asar = @"resources\app.asar";
    internal readonly bool Employee;
    internal readonly string Edition, App, Other, Key, PeerKey, Display;
    internal readonly List<string> Folders = new List<string>();
    internal readonly List<Release> Releases = new List<Release>();
    internal Release Current { get { return Releases[0]; } }
    const string Arp = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AGDesktop";
    internal Catalog(bool employee) {
      Employee = employee;
      Edition = employee ? "AG Desktop Managed" : "AG Desktop";
      Other = employee ? "AG Desktop" : "AG Desktop Managed";
      Key = Arp + (employee ? "Managed" : "");
      PeerKey = Arp + (employee ? "" : "Managed");
      App = Edition + ".exe";
      Display = employee ? "AG_> (Managed)" : "AG_>";
    }
    internal static Catalog Read() {
      using (var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("inventory"))
      using (var decoder=new GZipStream(stream,CompressionMode.Decompress))
      using (var reader=new StreamReader(decoder,new UTF8Encoding(false,true))) {
        var kind=reader.ReadLine();
        InstallFile.Require(kind=="personal" || kind=="employee");
        var catalog=new Catalog(kind=="employee");
        Release release=null;
        string line;
        while ((line=reader.ReadLine())!=null) {
          if (line.StartsWith("@",StringComparison.Ordinal)) {
            string[] header=line.Substring(1).Split('\t');
            InstallFile.Require(header.Length==2 && (catalog.Releases.Count==0 ?
              header[1]=="current" : Regex.IsMatch(header[1],"^[a-f0-9]{64}$")));
            release=new Release(header[0]) { Uninstaller=header[1] };
            catalog.Releases.Add(release);
            continue;
          }
          if (line.StartsWith("+",StringComparison.Ordinal)) {
            InstallFile.Require(release!=null && release==catalog.Current && release.Files.Count==0);
            string directory=line.Substring(1);
            ValidateName(directory);
            catalog.Folders.Add(directory);
            continue;
          }
          InstallFile.Require(release!=null && line.Length>65 && line[64]=='\t');
          string name=line.Substring(65), sha=line.Substring(0,64);
          ValidateName(name);
          InstallFile.Require(Regex.IsMatch(sha,"^[a-f0-9]{64}$") &&
            !String.Equals(name,Recovery,StringComparison.OrdinalIgnoreCase) &&
            !String.Equals(name,catalog.Other+".exe",StringComparison.OrdinalIgnoreCase));
          release.Files.Add(name,sha);
        }
        foreach (var r in catalog.Releases) {
          InstallFile.Require(r.Files.ContainsKey(catalog.App) && r.Files.ContainsKey(Asar) &&
            (!catalog.Employee || r.Version!="0.7.1") &&
            new Version(r.Version)<=new Version(catalog.Current.Version));
        }
        InstallFile.Require(catalog.Releases.Count>0);
        return catalog;
      }
    }
    static void ValidateName(string name) {
      InstallFile.Require(name.Length>0 && name.Length<=254 && name.IndexOfAny(Path.GetInvalidPathChars())<0 &&
        !name.Contains(":") && !name.Contains("/") && !Path.IsPathRooted(name));
      foreach(string part in name.Split('\\'))
        InstallFile.Require(part.Length>0 && part==part.TrimEnd(' ','.'));
    }
  }
}
