// SPDX-License-Identifier: GPL-2.0-only
// Windows GUI entry for the portable browser edition. No shell associations or user-supplied commands.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("forkedg 浏览器版")]
[assembly: AssemblyProduct("forkedg")]
[assembly: AssemblyDescription("使用默认浏览器打开本机管理面板")]

internal static class BrowserLauncher
{
    private static bool MatchesPackage(string path)
    {
        using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("start-browser.ps1"))
        using (var reader = new StreamReader(source))
            return reader.ReadToEnd().Replace("\r\n", "\n") == File.ReadAllText(path).Replace("\r\n", "\n");
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 0) return 2;
        string error = "请完整解压 Windows 版，确保浏览器入口与随包启动脚本版本一致。";
        try
        {
            // Support opening the executable beside forkedg.exe or next to its Windows-x64 folder.
            string dir = AppDomain.CurrentDomain.BaseDirectory;
            if (!File.Exists(Path.Combine(dir, "forkedg.exe"))) dir = Path.Combine(dir, "Windows-x64");
            string script = Path.Combine(dir, @"resources\app\desktop\start-browser.ps1");
            if (!File.Exists(Path.Combine(dir, "forkedg.exe")) || !MatchesPackage(script))
                throw new InvalidDataException();

            error = "无法启动 PowerShell 7，请检查是否已安装到 Program Files。";
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pwsh = Path.Combine(programFiles, @"PowerShell\7\pwsh.exe");
            if (!Path.IsPathRooted(pwsh) || !File.Exists(pwsh)) throw new FileNotFoundException();
            var start = new ProcessStartInfo(pwsh) {
                WorkingDirectory = dir, UseShellExecute = false, CreateNoWindow = true,
                Arguments = "-NoProfile -NonInteractive -File \"" + script + "\" -PortableTemp -SystemNode"
            };
            using (Process service = Process.Start(start))
                return service == null ? 1 : 0;
        }
        catch (Exception)
        {
            MessageBox.Show(error, "forkedg 浏览器版", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
