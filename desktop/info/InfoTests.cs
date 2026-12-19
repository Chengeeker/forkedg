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
        int queries = 0;
        bool passed = false;
        using (var home = new InfoWindow(app, app.Repo == "MSIInstaller" ? (Action)(() => {}) : null,
            (product, token) => { queries++; return Task.FromResult(releases); },
            url => { throw new Exception("Unexpected external launch"); }))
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
                            Require(Find<Button>(home, "检查更新").Top < Find<Button>(home, "关于应用").Top, "Order");
                            Capture(home, capture + "-home");
                            Find<Button>(home, "检查更新").PerformClick();
                            break;
                        case 1:
                            Find<RadioButton>(form, "正式版").Checked = true;
                            Find<Label>(form, "发现新版本 4.2.4");
                            Find<RadioButton>(form, "预发行版").Checked = true;
                            Find<Label>(form, "发现新版本 4.5.1-beta.1");
                            Require(queries == 1 && app.ReadChannel(), "One request, local channel");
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
                            Require(All(form).OfType<TextBox>().Single().Text.Contains("infinitycm@foxmail.com") && queries == 1, "offline privacy");
                            Require(All(form).OfType<TextBox>().Single().SelectionLength == 0, "Unexpected selection");
                            Capture(form, capture + "-privacy");
                            form.Close();
                            break;
                        case 6:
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
