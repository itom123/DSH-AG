using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;
using System.Reflection;

[assembly: AssemblyTitle("AG_> · 本机审阅")]
[assembly: AssemblyProduct("AG_> Review")]

internal sealed class Starter : Form
{
    readonly Label status = new Label();
    Process runner;
    Icon ownedIcon;
    bool ready;
    static readonly string home = AppDomain.CurrentDomain.BaseDirectory;

    [STAThread]
    static void Main()
    {
        bool acquired;
        using (var gate = new Mutex(true, @"Local\AGDesktopIsolatedReview", out acquired))
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (!acquired) {
                MessageBox.Show("本机审阅已在运行或正在关闭，请切换到 AG_> 窗口。", "AG_>");
                return;
            }
            Application.Run(new Starter());
        }
    }

    Starter()
    {
        Text = "AG_> · 本机审阅";
        RefreshShellIcon();
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        ControlBox = false;
        ClientSize = new Size(472, 201);
        BackColor = Color.White;
        ForeColor = Color.Black;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96, 96);
        Controls.Add(new Label {
            Text="AG_>", Font=new Font("Consolas",17,FontStyle.Bold),
            BackColor=Color.Black, ForeColor=Color.White, TextAlign=ContentAlignment.MiddleLeft,
            Padding=new Padding(24,0,0,0), Size=new Size(472,55), Location=new Point(0,0) });
        status.Font = new Font("Microsoft YaHei UI",11,FontStyle.Bold);
        status.Text = "正在准备独立的本机审阅环境";
        status.Location = new Point(22,79);
        status.Size = new Size(430,26);
        Controls.Add(status);
        Controls.Add(new ProgressBar { Style=ProgressBarStyle.Marquee, MarqueeAnimationSpeed=28,
            Size=new Size(426,6), Location=new Point(24,122) });
        Controls.Add(new Label {
            Text="使用一次性账户和本地模型，不会消耗正式额度。",
            ForeColor=Color.DimGray, Font=new Font("Microsoft YaHei UI",9),
            Location=new Point(22,150), Size=new Size(428,32) });
        Shown += delegate { StartReview(); };
    }

    // Keep the short-lived review host's shell icon in step with Windows.
    // Its own white card and black title strip have fixed, contrasting ink.
    void RefreshShellIcon()
    {
        bool dark = false;
        try {
            object light = Microsoft.Win32.Registry.GetValue(
                @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "SystemUsesLightTheme", 1);
            dark = light is int && (int)light == 0;
        } catch (System.Security.SecurityException) {
        } catch (UnauthorizedAccessException) {
        } catch (IOException) {}
        string file = Path.Combine(home,"app","resources",dark ? "ag-dark.ico" : "ag.ico");
        Icon next;
        try {
            next = new Icon(file);
        } catch (IOException) {
            next = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        } catch (ArgumentException) {
            next = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        }
        var previous = ownedIcon;
        Icon = ownedIcon = next;
        if (previous != null) previous.Dispose();
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing && ownedIcon != null) {
            ownedIcon.Dispose();
            ownedIcon = null;
        }
    }

    protected override void WndProc(ref Message message)
    {
        base.WndProc(ref message);
        if (!IsDisposed && (message.Msg == 0x001a || message.Msg == 0x031a)) RefreshShellIcon();
    }

    void StartReview()
    {
        try {
            string script = Path.Combine(home,"host","safe_run.py");
            string node = Path.Combine(home,"app","resources","runtime","node.exe");
            string entry = Path.Combine(home,"host","live.mjs");
            var info = new ProcessStartInfo {
                WorkingDirectory = home,
                FileName = Path.Combine(home,"host","python","python.exe"),
                Arguments = "-I -B -u \"" + script + "\" -- \"" + node + "\" \"" + entry + "\"",
                UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden,
                RedirectStandardError = true, RedirectStandardOutput = true
            };
            foreach (string key in new[] {"NODE_OPTIONS","NODE_PATH","PLAYWRIGHT_BROWSERS_PATH","DEBUG",
                "ELECTRON_RUN_AS_NODE","ELECTRON_ENABLE_LOGGING","PWDEBUG","NODE_EXTRA_CA_CERTS"})
                info.EnvironmentVariables.Remove(key);
            runner = new Process { StartInfo = info, EnableRaisingEvents = true };
            runner.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args) {
                var line = args.Data;
                if (line == null || IsDisposed) return;
                BeginInvoke((Action)delegate {
                    if (line.StartsWith("Temporary PostgreSQL")) status.Text = "正在启动本机 AG 服务";
                    if (line.StartsWith("Local AG web")) status.Text = "正在载入本地模型";
                    if (line.StartsWith("Model ready")) status.Text = "正在打开 AG_>";
                    if (line == "Desktop ready") { ready = true; Hide(); }
                    if (line == "Browser unavailable")
                        MessageBox.Show("无法打开测试登录页。请检查 Microsoft Edge，取消本次登录后重试。", Text);
                });
            };
            runner.ErrorDataReceived += delegate { /* Never display or persist raw process output. */ };
            runner.Exited += delegate {
                if (IsDisposed) return;
                BeginInvoke((Action)delegate {
                    if (runner.ExitCode != 0 || !ready)
                        MessageBox.Show("本机审阅未能正常完成。请确认文件完整、临时目录可写并保留足够内存。", Text);
                    Close();
                });
            };
            runner.Start();
            runner.BeginOutputReadLine();
            runner.BeginErrorReadLine();
        } catch {
            MessageBox.Show("未找到本机审阅组件。请保留启动程序旁的 app 和 host 文件夹。", Text);
            Close();
        }
    }
}
