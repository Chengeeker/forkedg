// Copyright (c) 2026 Chengeeker. SPDX-License-Identifier: MIT
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Chengeeker.AppInfo
{
    internal sealed class Product
    {
        internal readonly string Name, Version, Repo, Prefix, Key, License;
        internal Product(string name, string version, string repo, string prefix, string key, string license)
        {
            Name = name;
            Version = version;
            Repo = repo;
            Prefix = prefix;
            Key = key;
            License = license;
        }
        internal string TestFolder;
        internal string Folder { get { return TestFolder ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Chengeeker", Key); } }
        internal bool ReadChannel()
        {
            try { return File.ReadAllText(Path.Combine(Folder, "release-channel.txt")) == "preview"; }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }
        internal bool SaveChannel(bool preview)
        {
            try
            {
                Directory.CreateDirectory(Folder);
                File.WriteAllText(Path.Combine(Folder, "release-channel.txt"), preview ? "preview" : "stable");
                return true;
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }
        internal string Read(string resource)
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource))
            {
                if (stream == null) throw new InvalidDataException(resource);
                using (var file = new StreamReader(stream, Encoding.UTF8, true))
                    return file.ReadToEnd().Trim().Replace("\r\n", "\n").Replace("\n", Environment.NewLine);
            }
        }
    }

    [DataContract]
    internal sealed class Release
    {
        [DataMember(Name = "tag_name")] public string Tag;
        [DataMember(Name = "name")] public string Title;
        [DataMember(Name = "draft", IsRequired = true)] public bool Draft;
        [DataMember(Name = "prerelease", IsRequired = true)] public bool Preview;
        [DataMember(Name = "assets")] public Attachment[] Assets;
    }

    [DataContract]
    internal sealed class Attachment
    {
        [DataMember(Name = "name")] public string Name;
        [DataMember(Name = "state")] public string State;
        [DataMember(Name = "size")] public long Size;
    }

    internal sealed class Candidate : IComparable<Candidate>
    {
        private static readonly Regex Pattern = new Regex(@"^[vV]?([0-9]+(?:\.[0-9]+){1,3})(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?(?:\+[a-zA-Z0-9.-]+)?$");
        private readonly int[] numbers = new int[4];
        private string[] suffix;
        internal string Tag, Version, Package;

        internal string Link(Product app)
        {
            var root = "https://github.com/Chengeeker/" + app.Repo + "/releases/";
            var tag = Uri.EscapeDataString(Tag);
            return Package == null ? root + "tag/" + tag :
                root + "download/" + tag + "/" + Uri.EscapeDataString(Package);
        }

        private string MatchPackage(Product app, Attachment[] files)
        {
            if (files == null) return null;
            string expected;
            switch (app.Key)
            {
                case "MSIInstaller": expected = "MSIInstaller.exe"; break;
                case "PagesDeploy": expected = "Pages-Deploy-Windows.zip"; break;
                case "CFDataLocal": expected = "CFData-Local-Windows-" + Version + ".zip"; break;
                default: return null;
            }
            var names = files.Where(file => file != null && file.State == "uploaded" && file.Size > 0 &&
                String.Equals(file.Name, expected, StringComparison.OrdinalIgnoreCase)).ToArray();
            return names.Length == 1 ? names[0].Name : null;
        }

        internal static Candidate Parse(string input)
        {
            if (String.IsNullOrWhiteSpace(input) || input.Length > 120) return null;
            var text = input.Trim();
            var match = Pattern.Match(text);
            if (!match.Success) return null;
            var item = new Candidate { Version = text.TrimStart('v', 'V') };
            var pieces = match.Groups[1].Value.Split('.');
            for (int i = 0; i < pieces.Length; i++)
                if (!Int32.TryParse(pieces[i], out item.numbers[i])) return null;
            item.suffix = Regex.Matches(match.Groups[2].Value.ToLowerInvariant(), @"[0-9]+|[a-z]+")
                .Cast<Match>().Select(m => m.Value).ToArray();
            return item;
        }

        public int CompareTo(Candidate other)
        {
            for (int i = 0; i < numbers.Length; i++)
            {
                int order = numbers[i].CompareTo(other.numbers[i]);
                if (order != 0) return order;
            }
            if ((suffix.Length == 0) != (other.suffix.Length == 0)) return suffix.Length == 0 ? 1 : -1;
            for (int i = 0; i < Math.Min(suffix.Length, other.suffix.Length); i++)
            {
                var a = suffix[i];
                var b = other.suffix[i];
                bool numeric = Char.IsDigit(a[0]);
                if (numeric != Char.IsDigit(b[0])) return numeric ? -1 : 1;
                if (numeric && a.Length != b.Length) return a.Length.CompareTo(b.Length);
                int order = String.CompareOrdinal(a, b);
                if (order != 0) return order;
            }
            return suffix.Length.CompareTo(other.suffix.Length);
        }

        internal static Candidate Select(Product app, IEnumerable<Release> releases, bool preview)
        {
            Candidate best = null;
            foreach (var release in releases)
            {
                if (release == null || release.Draft || release.Preview != preview ||
                    String.IsNullOrEmpty(release.Tag) || !release.Tag.StartsWith(app.Prefix, StringComparison.Ordinal)) continue;
                var candidate = Parse(release.Tag.Substring(app.Prefix.Length));
                if (candidate == null && app.Repo == "MSIInstaller" && release.Tag == "正式版") candidate = Parse(release.Title);
                if (candidate == null || (best != null && candidate.CompareTo(best) <= 0)) continue;
                candidate.Tag = release.Tag;
                candidate.Package = candidate.MatchPackage(app, release.Assets);
                best = candidate;
            }
            return best;
        }
    }

    internal static class GitHub
    {
        internal sealed class RateLimitException : Exception { }
        internal static Release[] Decode(Stream data)
        {
            return (Release[])new DataContractJsonSerializer(typeof(Release[])).ReadObject(data);
        }
        internal static async Task<List<Release>> Read(Product app, CancellationToken cancel)
        {
            var rows = new List<Release>();
            using (var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false, UseDefaultCredentials = false })
            using (var client = new HttpClient(handler))
            {
                client.Timeout = TimeSpan.FromSeconds(15);
                client.MaxResponseContentBufferSize = 8 * 1024 * 1024;
                client.DefaultRequestHeaders.UserAgent.ParseAdd("Chengeeker-App-Update");
                client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
                for (int page = 1; ; page++)
                {
                    var url = "https://api.github.com/repos/Chengeeker/" + app.Repo + "/releases?per_page=100&page=" + page;
                    using (var response = await client.GetAsync(url, cancel).ConfigureAwait(false))
                    {
                        if ((int)response.StatusCode == 403 || (int)response.StatusCode == 429) throw new RateLimitException();
                        response.EnsureSuccessStatusCode();
                        using (var content = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                        {
                            Release[] items = Decode(content);
                            if (items == null) throw new InvalidDataException();
                            rows.AddRange(items);
                            if (items.Length < 100) return rows;
                        }
                    }
                }
            }
        }
    }

    internal sealed class InfoWindow : Form
    {
        private readonly Product app;
        private readonly Func<Product, CancellationToken, Task<List<Release>>> query;
        private readonly Action<string> open;
        private readonly TableLayoutPanel page;
        private readonly Font heading;
        private readonly Action choose;

        internal InfoWindow(Product product, Action installer = null,
            Func<Product, CancellationToken, Task<List<Release>>> fetch = null, Action<string> launch = null)
        {
            app = product;
            choose = installer;
            query = fetch ?? GitHub.Read;
            open = launch ?? (url => Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }));
            Text = app.Name;
            Font = new Font("Microsoft YaHei UI", 10.5f);
            heading = new Font(Font.FontFamily, 15f, FontStyle.Bold);
            BackColor = SystemColors.Window;
            ForeColor = SystemColors.WindowText;
            AutoScaleMode = AutoScaleMode.Dpi;
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(360, 350);
            ClientSize = new Size(474, installer == null ? 310 : 357);
            page = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(22, 17, 22, 18), ColumnCount = 1, AutoScroll = true };
            page.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            Controls.Add(page);
            Home();
        }

        private static Button ActionButton(string title, Action run)
        {
            var button = new Button {
                Text = title, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, UseVisualStyleBackColor = true,
                Padding = new Padding(12, 7, 12, 7), Margin = new Padding(3, 4, 3, 4), TextAlign = ContentAlignment.MiddleLeft
            };
            button.Click += (s, e) => run();
            return button;
        }

        private void Home()
        {
            page.Controls.Add(new Label { Text = app.Name, Font = heading, AutoSize = true, Margin = new Padding(4, 6, 0, 16) });
            if (choose != null) Add("选择 MSI 文件", choose);
            Add("检查更新", Updates);
            Add("开放源代码许可", () => Document(false));
            Add("隐私政策", () => Document(true));
            Add("关于应用", () => MessageBox.Show(this, app.Name + "\r\n版本 " + app.Version + "\r\nChengeeker", "关于应用", MessageBoxButtons.OK, MessageBoxIcon.Information));
        }

        private void Add(string label, Action run)
        {
            var b = ActionButton(label, run);
            b.Dock = DockStyle.Top;
            page.Controls.Add(b);
        }

        private Form Dialog(string title, int width, int height)
        {
            return new Form {
                StartPosition = FormStartPosition.CenterParent, ShowInTaskbar = false, AutoScaleMode = AutoScaleMode.Dpi,
                Font = Font, BackColor = BackColor, ForeColor = ForeColor, Text = title,
                MinimumSize = new Size(350, 300), ClientSize = new Size(width, height)
            };
        }

        private void Document(bool privacy)
        {
            using (var form = Dialog(privacy ? "隐私政策" : "开放源代码许可", 680, 600))
            {
                var main = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(20), ColumnCount = 1, RowCount = 3 };
                main.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
                main.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                main.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
                main.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                main.Controls.Add(new Label { Text = app.Name + (privacy ? " 隐私政策" : " · " + app.License), Font = heading, AutoSize = true, Padding = new Padding(0, 0, 0, 12) });
                var body = new TextBox { ReadOnly = true, Multiline = true, MaxLength = 0, BorderStyle = BorderStyle.None, BackColor = BackColor, ForeColor = ForeColor, Dock = DockStyle.Fill, Font = Font, WordWrap = true, ScrollBars = ScrollBars.Vertical };
                body.Text = app.Read(privacy ? "Privacy" : "Notices");
                main.Controls.Add(body);
                var close = ActionButton("关闭", form.Close);
                close.Anchor = AnchorStyles.Right;
                form.CancelButton = close;
                main.Controls.Add(close);
                form.Controls.Add(main);
                form.Shown += (sender, args) => { body.Select(0, 0); body.ScrollToCaret(); };
                form.ShowDialog(this);
            }
        }

        private static RadioButton ChannelButton(string title, bool selected)
        {
            var button = new RadioButton {
                Text = title, Appearance = Appearance.Button, TextAlign = ContentAlignment.MiddleCenter,
                AutoSize = true, Dock = DockStyle.Fill, FlatStyle = FlatStyle.Flat, Margin = new Padding(0),
                Padding = new Padding(6, 7, 6, 7), UseVisualStyleBackColor = false
            };
            button.FlatAppearance.CheckedBackColor = SystemColors.Highlight;
            Action sync = () => {
                var background = button.Checked ? SystemColors.Highlight : SystemColors.Window;
                button.BackColor = background;
                button.ForeColor = button.Checked ? SystemColors.HighlightText : SystemColors.WindowText;
                button.FlatAppearance.BorderColor = button.Checked ? SystemColors.Highlight : SystemColors.ControlDark;
                button.FlatAppearance.MouseOverBackColor = button.Checked ? background : SystemColors.Control;
            };
            button.CheckedChanged += (s, e) => sync();
            button.Checked = selected;
            sync();
            return button;
        }

        private static Label VersionCell(string text, bool value)
        {
            return new Label {
                Text = text, AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 4, 0, 4),
                TextAlign = value ? ContentAlignment.MiddleRight : ContentAlignment.MiddleLeft
            };
        }

        private static void StyleAction(Button button, bool primary, bool subtle)
        {
            button.FlatStyle = FlatStyle.Flat;
            button.FlatAppearance.BorderSize = 0;
            button.Dock = DockStyle.Fill;
            button.TextAlign = ContentAlignment.MiddleCenter;
            button.Padding = new Padding(8, 7, 8, 7);
            button.UseVisualStyleBackColor = false;
            button.BackColor = subtle ? SystemColors.Window : primary ? SystemColors.Highlight : SystemColors.Control;
            button.ForeColor = subtle && primary ? SystemColors.HotTrack :
                subtle ? SystemColors.WindowText : primary ? SystemColors.HighlightText : SystemColors.ControlText;
        }

        private void Updates()
        {
            using (var form = Dialog(app.Name, 390, 270))
            using (var cancel = new CancellationTokenSource())
            {
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.MaximizeBox = form.MinimizeBox = false;
                form.MinimumSize = Size.Empty;
                form.AutoSize = true;
                form.AutoSizeMode = AutoSizeMode.GrowAndShrink;
                form.AccessibleName = "检查更新";
                var box = new TableLayoutPanel {
                    AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Dock = DockStyle.Fill,
                    Padding = new Padding(24, 18, 24, 20), MinimumSize = new Size(392, 0),
                    ColumnCount = 2, RowCount = 7, Margin = new Padding(0)
                };
                box.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
                box.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
                for (int i = 0; i < box.RowCount; i++) box.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                form.Controls.Add(box);
                var title = new Label {
                    Text = "检查更新", TextAlign = ContentAlignment.MiddleCenter, Font = heading,
                    Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(0, 0, 0, 12)
                };
                box.Controls.Add(title, 0, 0);
                box.SetColumnSpan(title, 2);
                box.Controls.Add(VersionCell("当前版本", false), 0, 1);
                box.Controls.Add(VersionCell(app.Version, true), 1, 1);
                var resultKey = VersionCell("检查结果", false);
                var status = VersionCell("正在检查…", true);
                resultKey.Padding = status.Padding = new Padding(0, 0, 0, 13);
                box.Controls.Add(resultKey, 0, 2);
                box.Controls.Add(status, 1, 2);
                bool preview = app.ReadChannel();
                var stable = ChannelButton("正式版", !preview);
                var beta = ChannelButton("预发行版", preview);
                box.Controls.Add(stable, 0, 3);
                box.Controls.Add(beta, 1, 3);
                var browserError = VersionCell("无法打开浏览器", true);
                browserError.Visible = false;
                var close = ActionButton("关闭", form.Close);
                Candidate candidate = null;
                CancellationTokenSource active = null;
                Func<Task> refresh = null;
                var check = ActionButton("检查更新", async () => await refresh());
                var visit = ActionButton("下载更新", () => {
                    if (candidate == null) return;
                    try { open(candidate.Link(app)); browserError.Visible = false; }
                    catch (System.ComponentModel.Win32Exception) { browserError.Visible = true; }
                });
                StyleAction(visit, true, false);
                visit.Margin = new Padding(0, 14, 0, 0);
                visit.Visible = false;
                box.Controls.Add(visit, 0, 4);
                box.SetColumnSpan(visit, 2);
                box.Controls.Add(browserError, 0, 5);
                box.SetColumnSpan(browserError, 2);
                box.Controls.Add(close, 0, 6);
                box.Controls.Add(check, 1, 6);
                form.CancelButton = close;
                Action<bool> offer = newer => {
                    resultKey.Text = newer ? "最新版本" : "检查结果";
                    visit.Visible = newer;
                    browserError.Visible = false;
                    StyleAction(close, false, newer);
                    StyleAction(check, true, newer);
                    int gap = newer ? 5 : 14;
                    close.Margin = new Padding(0, gap, 6, 0);
                    check.Margin = new Padding(6, gap, 0, 0);
                };
                offer(false);
                Action reset = () => {
                    if (active != null) active.Cancel();
                    active = null;
                    candidate = null;
                    offer(false);
                    status.Text = "尚未检查";
                    check.Enabled = true;
                };
                refresh = async () => {
                    if (active != null || cancel.IsCancellationRequested) return;
                    reset();
                    bool requestedPreview = beta.Checked;
                    using (var operation = CancellationTokenSource.CreateLinkedTokenSource(cancel.Token))
                    {
                        active = operation;
                        check.Enabled = false;
                        status.Text = "正在检查…";
                        try
                        {
                            var results = await query(app, operation.Token);
                            if (operation.IsCancellationRequested) return;
                            candidate = Candidate.Select(app, results, requestedPreview);
                            bool newer = candidate != null && candidate.CompareTo(Candidate.Parse(app.Version)) > 0;
                            visit.Text = newer && candidate.Package != null ? "下载更新" : "查看发行页";
                            offer(newer);
                            status.Text = candidate == null ? (requestedPreview ? "暂无预发行版" : "暂无正式版") :
                                newer ? candidate.Version : "已是最新版本";
                        }
                        catch (Exception error)
                        {
                            if (!operation.IsCancellationRequested)
                                status.Text = error is GitHub.RateLimitException ?
                                    "请求过于频繁，请稍后重试" : "检查失败";
                        }
                        finally
                        {
                            if (active == operation)
                            {
                                active = null;
                                if (!cancel.IsCancellationRequested) check.Enabled = true;
                            }
                        }
                    }
                };
                beta.CheckedChanged += (s, e) => {
                    reset();
                    if (!app.SaveChannel(beta.Checked)) status.Text = "未能保存更新通道";
                };
                form.FormClosing += (s, e) => cancel.Cancel();
                form.Shown += async (s, e) => await refresh();
                form.ShowDialog(this);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) heading.Dispose();
            base.Dispose(disposing);
        }
    }
}
