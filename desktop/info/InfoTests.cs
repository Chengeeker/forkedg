// Copyright (c) 2026 Chengeeker. SPDX-License-Identifier: MIT
using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Text;
using System.Windows.Forms;
using System.Collections.Generic;
using System.Threading.Tasks;
using Chengeeker.AppInfo;

static class InfoTests
{
    static void Require(bool value, string message)
    {
        if (!value) throw new Exception(message);
    }
    static IEnumerable<Control> All(Control control)
    {
        foreach (Control item in control.Controls)
        {
            yield return item;
            foreach (Control nested in All(item)) yield return nested;
        }
    }
    static T Find<T>(Form form, string text) where T : Control
    {
        return All(form).OfType<T>().First(item => item.Text == text && item.Visible);
    }
    static void Capture(Form form, string file)
    {
        using (var bitmap = new Bitmap(form.ClientSize.Width, form.ClientSize.Height))
        {
            using (var g = Graphics.FromImage(bitmap)) g.Clear(form.BackColor);
            foreach (Control control in form.Controls) control.DrawToBitmap(bitmap, control.Bounds);
            bitmap.Save(file + ".png", System.Drawing.Imaging.ImageFormat.Png);
        }
    }

    [STAThread]
    static int Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var app = Program.Current;
        app.TestFolder = Path.Combine(Environment.CurrentDirectory, app.Key + "-test");
        Require(app.Read("Privacy").Contains("infinitycm@foxmail.com") && app.Read("Privacy").Contains("GitHub"), "Missing privacy");
        Require(app.Read("Notices").Contains("Copyright"), "Missing notices");
        Require(Candidate.Parse("1.10.0").CompareTo(Candidate.Parse("1.9.9")) > 0, "numeric");
        Require(Candidate.Parse("1.10.0-beta.10").CompareTo(Candidate.Parse("1.10.0-beta.2")) > 0, "beta");
        Require(Candidate.Parse("1.10.0").CompareTo(Candidate.Parse("1.10.0-rc1")) > 0, "stable");
        const string fixture = "[{\"tag_name\":\"正式版\",\"draft\":false,\"prerelease\":false,\"name\":\"v1.0.0\"}]";
        using (var data = new MemoryStream(Encoding.UTF8.GetBytes(fixture)))
        {
            var old = Candidate.Select(app, GitHub.Decode(data), false);
            Require(app.Repo == "MSIInstaller" ? old.Version == "1.0.0" : old == null, "legacy title");
        }
        var releases = new List<Release> {
            new Release { Tag = app.Prefix + "v4.2.1" },
            new Release { Tag = app.Prefix + "v4.5.1-beta.1", Preview = true },
            new Release { Tag = app.Prefix + "v4.2.4" },
            new Release { Tag = app.Prefix + "v7.0.0", Draft = true },
            new Release { Tag = "desktop-v9.5.7" },
            new Release { Tag = app.Prefix + "not-a-version" }
        };
        Require(Candidate.Select(app, releases, false).Version == "4.2.4", "stable filtering");
        Require(Candidate.Select(app, releases, true).Version == "4.5.1-beta.1", "preview filtering");
        Require(Candidate.Select(app, new Release[0], true) == null, "empty");
        string expected = app.Key == "MSIInstaller" ? "MSIInstaller.exe" :
            app.Key == "PagesDeploy" ? "Pages-Deploy-Windows.zip" : "CFData-Local-Windows-4.5.1-beta.1.zip";
        releases[1].Assets = new[] {
            new Attachment { Name = "other.zip", State = "uploaded", Size = 1 },
            new Attachment { Name = expected, State = "starter", Size = 0 },
            new Attachment { Name = expected, State = "uploaded", Size = 10 }
        };
        string target = "https://github.com/Chengeeker/" + app.Repo + "/releases/download/" + releases[1].Tag + "/" + expected;
        Require(Candidate.Select(app, releases, true).Link(app) == target, "download link");
        Require(Candidate.Select(app, releases, false).Link(app).Contains("/releases/tag/"), "page fallback");
        Require(app.SaveChannel(false), "initial channel");
        string opened = null;
        int queries = 0;
        bool passed = false;
        using (var home = new InfoWindow(app, app.Repo == "MSIInstaller" ? (Action)(() => {}) : null,
            (product, token) => { queries++; return Task.FromResult(releases); },
            url => { opened = url; }))
        using (var timer = new System.Windows.Forms.Timer { Interval = 350 })
        {
            string capture = app.Key;
            int step = 0;
            timer.Tick += (sender, e) => {
                try
                {
                    var form = Application.OpenForms.Cast<Form>().Last();
                    switch (step++)
                    {
                        case 0:
                            Require(queries == 0, "No startup request");
                            string[] labels = { "检查更新", "开放源代码许可", "隐私政策", "关于应用" };
                            for (int i = 1; i < labels.Length; i++)
                                Require(Find<Button>(home, labels[i - 1]).Top < Find<Button>(home, labels[i]).Top, "Order");
                            Capture(home, capture + "-home");
                            Find<Button>(home, "检查更新").PerformClick();
                            break;
                        case 1:
                            Find<RadioButton>(form, "正式版").Checked = true;
                            var current = Find<Label>(form, "当前版本");
                            var latest = Find<Label>(form, "最新版本");
                            var available = Find<Label>(form, "4.2.4");
                            Require(current.Left == latest.Left && current.Bottom <= latest.Top, "label alignment");
                            Require(Find<Label>(form, app.Version).Right == available.Right, "value alignment");
                            var stable = Find<RadioButton>(form, "正式版");
                            var preview = Find<RadioButton>(form, "预发行版");
                            Require(Math.Abs(stable.Width - preview.Width) <= 1 && available.Bottom <= stable.Top, "equal segments");
                            Capture(form, capture + "-fallback");
                            Find<RadioButton>(form, "预发行版").Checked = true;
                            Require(queries == 1 && app.ReadChannel(), "One request, local channel");
                            Require(!All(form).Any(item => item.Visible && item.Text == "4.2.4"), "stale result");
                            Find<Label>(form, "检查结果");
                            Find<Label>(form, "尚未检查");
                            var close = Find<Button>(form, "关闭");
                            var manual = Find<Button>(form, "检查更新");
                            Require(Math.Abs(close.Width - manual.Width) <= 1 && close.Right < manual.Left, "equal actions");
                            Capture(form, capture + "-idle");
                            Require(!All(form).Any(item => item.Visible && item.Text == "查看发行页"), "stale link");
                            Find<Button>(form, "检查更新").PerformClick();
                            Find<Label>(form, "4.5.1-beta.1");
                            Require(queries == 2 && opened == null, "manual only");
                            var action = Find<Button>(form, "下载更新");
                            Require(action.Left == close.Left && action.Right == manual.Right && action.Bottom <= manual.Top, "full width action");
                            Require(manual.Bottom < form.ClientSize.Height && manual.Right < form.ClientSize.Width, "fits in dialog");
                            action.PerformClick();
                            Require(opened == target, "correct file");
                            Capture(form, capture + "-check");
                            form.Close();
                            break;
                        case 2: Find<Button>(home, "开放源代码许可").PerformClick(); break;
                        case 3:
                            Require(All(form).OfType<TextBox>().Single().Text.Length == app.Read("Notices").Length, "license");
                            Capture(form, capture + "-licenses");
                            form.Close();
                            break;
                        case 4: Find<Button>(home, "隐私政策").PerformClick(); break;
                        case 5:
                            Require(All(form).OfType<TextBox>().Single().Text.Contains("infinitycm@foxmail.com") && queries == 2, "offline privacy");
                            Require(All(form).OfType<TextBox>().Single().SelectionLength == 0, "Unexpected selection");
                            Capture(form, capture + "-privacy");
                            form.Close();
                            break;
                        case 6: Find<Button>(home, "检查更新").PerformClick(); break;
                        case 7:
                            Require(queries == 3 && Find<RadioButton>(form, "预发行版").Checked, "remember and check on reopen");
                            Find<Label>(form, "4.5.1-beta.1");
                            form.Close();
                            break;
                        case 8:
                            timer.Stop();
                            passed = true;
                            home.Close();
                            break;
                    }
                }
                catch (Exception ex)
                {
                    timer.Stop();
                    Console.Error.WriteLine(ex);
                    Application.Exit();
                }
            };
            timer.Start();
            Application.Run(home);
        }
        return passed ? 0 : 1;
    }
}
