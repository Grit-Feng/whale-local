using System;

namespace WhaleLauncher
{
    /// <summary>本地定制版的发行边界，不能被旧清单、环境变量或配置覆盖。</summary>
    public static class LocalDistribution
    {
        public const string ProductName = "本地微信助手";
        public const string Publisher = "grit";
        public const string DirectoryName = "WhaleLocal";
        public static bool RemoteUpdatesEnabled => false;

        public static string ManualUpdateMessage(string version)
            => "当前版本：v" + (string.IsNullOrWhiteSpace(version) ? "未知" : version)
                + "\n\n此版本由 grit 本地维护，使用手动更新。\n"
                + "请先关闭本地微信助手，再运行本地新版安装包，安装到原目录。\n"
                + "覆盖安装保留 config.json 和 data。\n\n"
                + "软件不会自动访问、下载或执行上游更新。";
    }
}
