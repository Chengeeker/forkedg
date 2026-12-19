// Copyright (c) 2026 Chengeeker. SPDX-License-Identifier: MIT
using System;
using System.Net;
using System.Windows.Forms;
using Chengeeker.AppInfo;

[assembly: System.Reflection.AssemblyTitle("CFData 本地工具")]
[assembly: System.Reflection.AssemblyVersion("1.0.2.0")]

internal static class Program
{
    internal static readonly Product Current = new Product("CFData 本地工具", "1.0.2", "forkedg", "local-cfdata-", "CFDataLocal", "GPL-3.0-or-later");

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        using (var form = new InfoWindow(Current)) Application.Run(form);
    }
}
