# Shared by shell-icons.ps1 and installer-preview.ps1. Compare an HICON that
# Windows returns with the matching layer of a shipped AG .ico: colour on the
# opaque plate and ink, alpha everywhere and the 1-bit AND mask wherever the
# layer is fully clear or fully opaque. Sample points match window-art.ps1.
# Icons from the shell image list can return an all-opaque AND mask and draw
# from alpha (Maskless). Outside counts differences beyond the lower-left
# corner where the shell draws its shortcut arrow.
# Append the C# below to a TypeDefinition. It declares no using directives.
$AGIconPixelsSource = @"
public static class AGIconPixels {
  public sealed class Layer { public int Size; public byte[] Pixels; public bool[] Clear; }
  public sealed class Match { public int Color; public int Alpha; public int Mask; public int Outside; }
  public sealed class Sample {
    public int Width, Height, Plate, A, G, CornerAlpha;
    public bool Exact, Maskless;
    public Match Light, Dark;
  }
  [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
  struct IconInfo { public bool icon; public int x, y; public System.IntPtr mask, color; }
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool GetIconInfo(System.IntPtr icon, out IconInfo info);
  [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern bool DeleteObject(System.IntPtr item);
  [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern int GetDIBits(System.IntPtr dc, System.IntPtr bitmap, uint start, uint lines, byte[] bits, byte[] info, uint usage);
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern System.IntPtr GetDC(System.IntPtr window);
  [System.Runtime.InteropServices.DllImport("user32.dll")] static extern int ReleaseDC(System.IntPtr window, System.IntPtr dc);
  const int Tolerance = 2;

  // png-to-ico writes uncompressed 32-bit layers: bottom-up BGRA, then an
  // AND mask padded to 32 bits per row, where 1 means fully transparent.
  public static System.Collections.Generic.Dictionary<int, Layer> ReadIco(string path) {
    byte[] d = System.IO.File.ReadAllBytes(path);
    if (d.Length < 6 || System.BitConverter.ToUInt16(d, 0) != 0 || System.BitConverter.ToUInt16(d, 2) != 1)
      throw new System.Exception("Not an icon file: " + System.IO.Path.GetFileName(path));
    var layers = new System.Collections.Generic.Dictionary<int, Layer>();
    for (int i = 0, count = System.BitConverter.ToUInt16(d, 4); i < count; i++) {
      int e = 6 + 16 * i;
      int n = d[e] == 0 ? 256 : d[e];
      int length = System.BitConverter.ToInt32(d, e + 8), at = System.BitConverter.ToInt32(d, e + 12);
      if ((d[e + 1] == 0 ? 256 : d[e + 1]) != n || at < 0 || length < 40 || at + length > d.Length || layers.ContainsKey(n))
        throw new System.Exception("Invalid icon directory");
      if (System.BitConverter.ToInt32(d, at) != 40 || System.BitConverter.ToInt32(d, at + 4) != n ||
          System.BitConverter.ToInt32(d, at + 8) != 2 * n || System.BitConverter.ToUInt16(d, at + 14) != 32 ||
          System.BitConverter.ToInt32(d, at + 16) != 0)
        throw new System.Exception("Review the icon format: expected uncompressed 32-bit layers");
      int stride = (n + 31) / 32 * 4, xor = at + 40, and = xor + n * n * 4;
      if (and + stride * n > at + length) throw new System.Exception("Truncated icon layer");
      var layer = new Layer { Size = n, Pixels = new byte[n * n * 4], Clear = new bool[n * n] };
      for (int y = 0; y < n; y++) {
        int row = n - 1 - y;
        System.Buffer.BlockCopy(d, xor + row * n * 4, layer.Pixels, y * n * 4, n * 4);
        for (int x = 0; x < n; x++)
          layer.Clear[y * n + x] = ((d[and + row * stride + x / 8] >> (7 - x % 8)) & 1) == 1;
      }
      layers[n] = layer;
    }
    return layers;
  }

  // The handle stays owned by the caller. GetIconInfo returns two bitmap
  // copies, which are released here.
  public static Sample Inspect(System.IntPtr icon, System.Collections.Generic.Dictionary<int, Layer> light,
      System.Collections.Generic.Dictionary<int, Layer> dark, string png) {
    if (icon == System.IntPtr.Zero) throw new System.Exception("No icon for " + System.IO.Path.GetFileName(png));
    var s = new Sample();
    byte[] px;
    using (var image = System.Drawing.Icon.FromHandle(icon).ToBitmap()) {
      s.Width = image.Width;
      s.Height = image.Height;
      if (s.Width != s.Height || s.Width < 16 || s.Width > 256) throw new System.Exception("Unexpected shell icon");
      image.Save(png, System.Drawing.Imaging.ImageFormat.Png);
      var data = image.LockBits(new System.Drawing.Rectangle(0, 0, s.Width, s.Height),
        System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
      try {
        px = new byte[s.Width * s.Height * 4];
        for (int y = 0; y < s.Height; y++)
          System.Runtime.InteropServices.Marshal.Copy(data.Scan0 + y * data.Stride, px, y * s.Width * 4, s.Width * 4);
      } finally { image.UnlockBits(data); }
    }
    int n = s.Width;
    bool[] clear = null;
    IconInfo info;
    if (!GetIconInfo(icon, out info)) throw new System.Exception("Cannot read icon bitmaps");
    try {
      if (info.color != System.IntPtr.Zero && info.mask != System.IntPtr.Zero) {
        byte[] header = new byte[40 + 1024], bits = new byte[n * n * 4];
        System.BitConverter.GetBytes(40).CopyTo(header, 0);
        System.BitConverter.GetBytes(n).CopyTo(header, 4);
        System.BitConverter.GetBytes(-n).CopyTo(header, 8);
        System.BitConverter.GetBytes((short)1).CopyTo(header, 12);
        System.BitConverter.GetBytes((short)32).CopyTo(header, 14);
        System.IntPtr dc = GetDC(System.IntPtr.Zero);
        try {
          if (GetDIBits(dc, info.mask, 0, (uint)n, bits, header, 0) == n) {
            clear = new bool[n * n];
            for (int i = 0; i < n * n; i++) clear[i] = bits[4 * i] != 0 || bits[4 * i + 1] != 0 || bits[4 * i + 2] != 0;
          }
        } finally { ReleaseDC(System.IntPtr.Zero, dc); }
      }
    } finally {
      if (info.mask != System.IntPtr.Zero) DeleteObject(info.mask);
      if (info.color != System.IntPtr.Zero) DeleteObject(info.color);
    }
    if (clear == null) throw new System.Exception("Cannot read the icon mask");
    s.Maskless = System.Array.IndexOf(clear, true) < 0;
    s.Plate = px[(n / 4 * n + n / 2) * 4 + 2];
    s.A = px[(n / 2 * n + n * 3 / 10) * 4 + 2];
    s.G = px[(n / 2 * n + n * 7 / 10) * 4 + 2];
    s.CornerAlpha = px[3];
    Layer l, k;
    s.Exact = light.TryGetValue(n, out l) & dark.TryGetValue(n, out k);
    if (s.Exact) {
      s.Light = Compare(px, clear, l);
      s.Dark = Compare(px, clear, k);
    }
    return s;
  }

  static Match Compare(byte[] px, bool[] clear, Layer r) {
    var m = new Match();
    int n = r.Size;
    for (int i = 0; i < n * n; i++) {
      int a = r.Pixels[4 * i + 3];
      bool differs = System.Math.Abs(px[4 * i + 3] - a) > Tolerance;
      if (differs) m.Alpha++;
      if (a == 255)
        for (int c = 0; c < 3; c++)
          if (System.Math.Abs(px[4 * i + c] - r.Pixels[4 * i + c]) > Tolerance) { m.Color++; differs = true; break; }
      if (differs && (i % n >= 5 * n / 8 || i / n < 3 * n / 8)) m.Outside++;
      if ((a == 0 || a == 255) && clear[i] != r.Clear[i]) m.Mask++;
    }
    return m;
  }
}
"@

function ConvertTo-AGIconRecord($Sample) {
  $match = {
    param($m)
    if ($null -eq $m) { return $null }
    [ordered]@{ color = $m.Color; alpha = $m.Alpha; mask = $m.Mask; outside = $m.Outside }
  }
  [ordered]@{
    width = $Sample.Width; height = $Sample.Height; plate = $Sample.Plate; a = $Sample.A; g = $Sample.G
    cornerAlpha = $Sample.CornerAlpha; exact = $Sample.Exact; maskless = $Sample.Maskless
    light = (& $match $Sample.Light); dark = (& $match $Sample.Dark)
  }
}
