// Copyright (c) 2026 Chengeeker. SPDX-License-Identifier: MIT
using System;
using System.Net;
using System.Windows.Forms;
using Chengeeker.AppInfo;

[assembly: System.Reflection.AssemblyTitle("Pages 部署工具")]
[assembly: System.Reflection.AssemblyVersion("1.1.2.0")]

internal static class Program
{
    internal static readonly Product Current = new Product("Pages 部署工具", "1.1.2", "forkedg", "pages-deploy-", "PagesDeploy", "GPL-2.0");

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        using (var form = new InfoWindow(Current)) Application.Run(form);
    }
}
