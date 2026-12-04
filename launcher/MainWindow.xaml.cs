using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Runtime.InteropServices;
using System.Windows.Interop;
using System.Windows.Input;
using System.Windows.Threading;
using WhaleLauncher.Views;

namespace WhaleLauncher
{
    public sealed class NavEntry
    {
        public string Key { get; set; }
        public string Label { get; set; }
        public Geometry Icon { get; set; }
        public override string ToString() => Label ?? Key ?? "";
    }

    public partial class MainWindow : Window
    {
        private readonly RuntimeSupervisor _sup;
        private readonly DispatcherTimer _timer;
        private readonly Dictionary<string, UserControl> _pages = new Dictionary<string, UserControl>();
        private bool _busy;
        private bool _refreshing;
        private bool _memoryNoticeChecked;
        private readonly bool _previewOnly;
        private IntPtr _captionIcon;

        private static readonly NavEntry[] NavKeys =
        {
            new NavEntry { Key = "状态", Label = "总览", Icon = Geometry.Parse("M4 4h7v7H4z M13 4h7v4h-7z M13 10h7v10h-7z M4 13h7v7H4z") },
            new NavEntry { Key = "人设", Label = "人设", Icon = Geometry.Parse("M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7") },
            new NavEntry { Key = "表情包", Label = "表情包", Icon = Geometry.Parse("M4 4h16v16H4z M8.5 9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z M20 16l-4.6-4.6L7 20") },
            new NavEntry { Key = "朋友圈", Label = "朋友圈", Icon = Geometry.Parse("M4 8h3l2-3h6l2 3h3v12H4z M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z") },
            new NavEntry { Key = "主动与提醒", Label = "主动与提醒", Icon = Geometry.Parse("M18 8a6 6 0 0 0-12 0c0 7-3 8-3 8h18s-3-1-3-8 M10.5 20a2 2 0 0 0 3 0") },
            new NavEntry { Key = "特别关注", Label = "特别关注", Icon = Geometry.Parse("M12 3l2.8 5.7L21 9.6l-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z") },
            new NavEntry { Key = "微信桥接", Label = "微信连接", Icon = Geometry.Parse("M21 11.5a8.4 8.4 0 0 1-9 8.4 9.9 9.9 0 0 1-4-.9L3 21l1.9-3.5a8.4 8.4 0 1 1 16.1-6Z M8 10h8 M8 13h5") },
            new NavEntry { Key = "技能", Label = "技能", Icon = Geometry.Parse("M4 4h6v3a3 3 0 0 0 6 0V4h4v6h-3a3 3 0 0 0 0 6h3v4H4z") },
            new NavEntry { Key = "诊断", Label = "诊断", Icon = Geometry.Parse("M3 12h4l2-5 4 10 2-5h6") },
            new NavEntry { Key = "设置", Label = "设置", Icon = Geometry.Parse("M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.56 1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.56 1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.12.4.5.86 1.56 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z") },
        };

        public MainWindow() : this(false, null) { }

        public MainWindow(bool previewOnly, string baseDirectoryOverride = null)
        {
            _previewOnly = previewOnly;
            InitializeComponent();
            var saveToast=new SaveToastHost();System.Windows.Controls.Grid.SetRowSpan(saveToast,20);System.Windows.Controls.Grid.SetColumnSpan(saveToast,20);System.Windows.Controls.Panel.SetZIndex(saveToast,10000);LayoutRoot.Children.Add(saveToast);
            LayoutRoot.Children.Remove(OverviewActions);

            // 截图使用隔离目录，防止预览轮转真实日志或连接已运行的实例。
            var dir = baseDirectoryOverride ?? (_previewOnly
                ? Path.Combine(Path.GetTempPath(), "whale-ui-preview-" + Guid.NewGuid().ToString("N"))
                : AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar));
            _sup = new RuntimeSupervisor(dir);

            SetUpdateButton(false);

            foreach (var k in NavKeys) Nav.Items.Add(k);
            Nav.Items.Insert(4, new NavEntry { Key = "语音发送", Label = "语音发送", Icon = Geometry.Parse("M9 3h6v12H9z M5 10v3a7 7 0 0 0 14 0v-3 M12 20v3 M8 23h8") });
            Nav.SelectedIndex = 0;

            if (!_previewOnly) _sup.Say("启动器就绪 · " + dir);

            Appearance.Changed += OnAppearanceChanged;
            ApplyAppearance();

            _timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
            _timer.Tick += async (_, __) =>
            {
                await RefreshAsync();
                await MaybePeriodicUpdateCheckAsync();
            };
            if (!_previewOnly) _timer.Start();
            else
            {
                BtnToggle.IsEnabled = BtnRestart.IsEnabled = BtnUpdate.IsEnabled = BtnTheme.IsEnabled = false;
            }

            Loaded += async (_, __) =>
            {
                Nav.SelectedIndex = 0;
                HideCaptionIcon();
                if (_previewOnly) return;
                if (LocalDistribution.RemoteUpdatesEnabled) _ = SilentUpdateCheckAsync();
                await _sup.StartConfigurationAsync();
                await RefreshAsync();
            };
            Closing += OnClosingDuringUpdate;
            Closed += (_, __) =>
            {
                if (_captionIcon != IntPtr.Zero) { DestroyIcon(_captionIcon); _captionIcon = IntPtr.Zero; }
                Appearance.Changed -= OnAppearanceChanged;
                _timer.Stop();
                if (!_previewOnly) _sup.Dispose();
            };
        }

        // ── 检查更新（左下角按钮 + 右上角小横幅）────────────────
        private bool _updating;
        private bool _checkingUpdates;
        private ManifestCheck _lastManifest;
        private DateTime _lastManifestCheck = DateTime.MinValue;

        // 挂后台不关的用户也要能看到新版：每 6 小时静默查一次（只提示，不拦人）。
        private const int PeriodicCheckHours = 6;

        private void ShowToast(string text)
        {
            var opening = UpdateToast.Visibility != Visibility.Visible;
            var manifest = _lastManifest?.Manifest;
            UpdateToastText.Text = text ?? "已检测到新版本";
            UpdateToastNotes.Text = UpdateManifestService.ReleaseSummary(manifest);
            var details = UpdateManifestService.ReleaseDetails(manifest);
            if (opening || details != UpdateToastDetails.Text) UpdateToastDetailsExpander.IsExpanded = false;
            UpdateToastDetails.Text = details;
            UpdateToastDetailsExpander.Visibility = details.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
            UpdateToast.Visibility = Visibility.Visible;
            if (opening)
            {
                UpdateToastSlide.BeginAnimation(TranslateTransform.YProperty,
                    new DoubleAnimation(-32, 0, TimeSpan.FromMilliseconds(220))
                    { EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseOut } });
                UpdateToast.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(180)));
            }
        }

        private void HideToast()
        {
            UpdateToast.Visibility = Visibility.Collapsed;
        }

        private void OnToastUpdateClick(object sender, RoutedEventArgs e)
        {
            if (_lastManifest != null && _lastManifest.HasUpdate) _ = RunUpdateAsync(_lastManifest, askFirst: true);
            else OnCheckUpdate(sender, null);
            e.Handled = true;
        }

        private void OnToastDismissClick(object sender, RoutedEventArgs e) => HideToast();

        /// <summary>
        /// 内核启动时如果自动迁移了 3.x 旧记忆，弹一次「已导入并转换格式」。
        /// 服务端在 data\memory\import-report.json 记报告，这里看完就 ack，之后重启不再弹。
        /// </summary>
        private async Task CheckMemoryImportNoticeAsync()
        {
            try
            {
                var res = await Api.Get(_sup.Url, "/api/memory/import/notice");
                if (!res.Ok) return;
                var notice = res.Prop("notice");
                if (notice.ValueKind != JsonValueKind.Object) return;

                var imported = NestedLong(notice, "imported");
                var merged = NestedLong(notice, "merged");
                var messages = NestedLong(notice, "messages");
                var notes = NestedLong(notice, "notes");
                var skipped = NestedLong(notice, "skipped");

                var text = "检测到旧版本（3.x）记忆，已自动导入并转换格式：\n\n";
                if (imported > 0) text += "· 新增 " + imported + " 个聊天\n";
                if (merged > 0) text += "· 合并 " + merged + " 个已有聊天\n";
                text += "· 补进 " + messages + " 条消息 / " + notes + " 条偏好\n";
                if (skipped > 0) text += "· " + skipped + " 个聊天转换失败，详见 data\\whale.log\n";
                text += "\n原文件保留在 data\\memory\\legacy\\，不会删除。\n"
                      + "以后可以在「设置 → 高级 → 旧版记忆」里手动再识别。";

                MessageBox.Show(this, text, "记忆已导入", MessageBoxButton.OK, MessageBoxImage.Information);
                await Api.Post(_sup.Url, "/api/memory/import/ack", "{}");
            }
            catch
            {
                // 提示失败不影响启动，下次启动会再试
            }
        }

        private static long NestedLong(JsonElement el, string name)
        {
            if (el.ValueKind == JsonValueKind.Object && el.TryGetProperty(name, out var v)
                && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n)) return n;
            return 0;
        }

        private void SetUpdateButton(bool hasUpdate)
        {
            BtnUpdate.Content = !LocalDistribution.RemoteUpdatesEnabled ? "手动更新" : hasUpdate ? "有新版本" : "检查更新";
        }

        private async void OnCheckUpdate(object sender, RoutedEventArgs e)
        {
            if (_previewOnly || _updating || _checkingUpdates) return;
            if (!LocalDistribution.RemoteUpdatesEnabled)
            {
                ShowManualUpdate();
                return;
            }
            _checkingUpdates = true;
            BtnUpdate.IsEnabled = false;
            StatusLine.Text = "正在检查更新…";
            try
            {
                var chk = await UpdateManifestService.FetchAsync(_sup.BaseDir);
                _lastManifestCheck = DateTime.Now;
                ApplyManifestPolicy(chk, true);
            }
            finally
            {
                BtnUpdate.IsEnabled = true;
                _checkingUpdates = false;
            }
        }

        /// <summary>
        /// 拿清单结果决定界面形态。这里只做「提示 / 强制 / 禁止启动」的判定，
        /// 不下载；真下载交给 UpdateService 下载官方安装包。
        /// </summary>
        private async Task SilentUpdateCheckAsync()
        {
            if (!LocalDistribution.RemoteUpdatesEnabled) return;
            if (_previewOnly || _updating || _checkingUpdates) return;
            _checkingUpdates = true;
            _lastManifestCheck = DateTime.Now;
            try
            {
                var chk = await UpdateManifestService.FetchAsync(_sup.BaseDir);
                ApplyManifestPolicy(chk, false, allowBlocking: false);
            }
            finally { _checkingUpdates = false; }
        }

        /// <summary>
        /// 挂后台一直不关的用户，也需要知道有新版。
        /// 运行中只更新提示和按钮，不弹强制窗——人正在用，突然盖遮罩太粗暴；
        /// 强制 / 熔断仍然只在「启动」那一刻判定，下次重启才真的拦。
        /// </summary>
        private async Task MaybePeriodicUpdateCheckAsync()
        {
            if (!LocalDistribution.RemoteUpdatesEnabled) return;
            if (_updating) return;
            if ((DateTime.Now - _lastManifestCheck).TotalHours < PeriodicCheckHours) return;
            await SilentUpdateCheckAsync();
        }

        private void ApplyManifestPolicy(ManifestCheck chk, bool interactive, bool allowBlocking = true)
        {
            if (!LocalDistribution.RemoteUpdatesEnabled)
            {
                _lastManifest = null;
                HideToast();
                SetUpdateButton(false);
                if (interactive) ShowManualUpdate();
                return;
            }
            switch (chk.Policy)
            {
                case UpdatePolicy.Kill:
                    if (!allowBlocking)
                    {
                        // 定时检查不拦人：只在状态行说明，下次启动才真的停用
                        _lastManifest = chk;
                        SetUpdateButton(chk.HasUpdate);
                        ShowToast("当前版本已停用，请更新到 v" + chk.Manifest.Latest);
                        StatusLine.Text = "当前版本已被停用，下次启动需要更新";
                        return;
                    }
                    _lastManifest = null;
                    SetUpdateButton(false);
                    ShowKilled(chk);
                    return;

                case UpdatePolicy.Force:
                    if (!allowBlocking)
                    {
                        // 运行中不打断，退化成提示
                        _lastManifest = chk;
                        SetUpdateButton(true);
                        ShowToast("必须更新到 v" + chk.Manifest.Latest);
                        StatusLine.Text = "当前版本需要更新到 v" + chk.Manifest.Latest + "（下次启动生效）";
                        return;
                    }
                    _lastManifest = chk;
                    SetUpdateButton(true);
                    ShowToast("必须更新到 v" + chk.Manifest.Latest);
                    StatusLine.Text = "当前 v" + chk.Current + " 已停止支持，需要更新到 v" + chk.Manifest.Latest;
                    _ = RunUpdateAsync(chk, askFirst: false);   // 强制态不给「以后再说」
                    return;

                case UpdatePolicy.Warn:
                    _lastManifest = chk;
                    SetUpdateButton(true);
                    ShowToast("已检测到新版本 v" + chk.Manifest.Latest);
                    StatusLine.Text = chk.FromCache
                        ? "发现新版本 v" + chk.Manifest.Latest + "（" + chk.Error + "）"
                        : "发现新版本 v" + chk.Manifest.Latest + "（当前 v" + chk.Current + "）";
                    if (interactive) _ = RunUpdateAsync(chk, askFirst: true);
                    return;

                default:
                    _lastManifest = null;
                    HideToast();
                    SetUpdateButton(false);
                    StatusLine.Text = chk.Error.Length > 0
                        ? "检查更新失败：" + chk.Error + "（不影响使用）"
                        : "已是最新 v" + (chk.Current.Length > 0 ? chk.Current : "?");
                    return;
            }
        }

        /// <summary>被熔断：说明原因后退出，不创建主界面。宁可停掉，也别让人用会写坏数据的版本。</summary>
        private void ShowKilled(ManifestCheck chk)
        {
            var msg = "当前版本 v" + chk.Current + " 已被停用。\n\n"
                + (chk.Manifest != null && chk.Manifest.Message.Length > 0
                    ? chk.Manifest.Message
                    : "这个版本存在已知的严重问题，请下载最新版。")
                + "\n\n请到 GitHub Releases 下载最新安装包。";
            MessageBox.Show(msg, "版本已停用", MessageBoxButton.OK, MessageBoxImage.Stop);
            Application.Current.Shutdown();
        }

        /// <summary>
        /// 真正下载并换版：下载官方安装包、校验 SHA256 后静默覆盖安装。
        /// askFirst=false 用于强制态：不再问「现在更新吗」。
        /// </summary>
        private void ShowManualUpdate()
        {
            StatusLine.Text = "本地维护版本 · 手动更新";
            MessageBox.Show(this, LocalDistribution.ManualUpdateMessage(UpdateManifestService.LocalVersion(_sup.BaseDir)),
                "手动更新", MessageBoxButton.OK, MessageBoxImage.Information);
        }

        private async Task RunUpdateAsync(ManifestCheck chk, bool askFirst)
        {
            if (!LocalDistribution.RemoteUpdatesEnabled)
            {
                if (!_previewOnly) ShowManualUpdate();
                return;
            }
            if (_updating || chk == null || chk.Manifest == null) return;
            var latest = chk.Manifest.Latest;

            if (askFirst)
            {
                var answer = MessageBox.Show(
                    "发现新版本 v" + latest + "（当前 v" + chk.Current + "）。\n\n"
                    + (chk.Manifest.Message.Length > 0 ? chk.Manifest.Message + "\n\n" : "")
                    + "更新会下载官方安装包，校验 SHA256 后覆盖安装；data\\ 和 config.json 不会被改动。\n"
                    + "更新期间启动器会退出，结束后自动重新打开。\n\n现在更新吗？",
                    "检查更新", MessageBoxButton.YesNo, MessageBoxImage.Question);
                if (answer != MessageBoxResult.Yes) return;
            }

            _updating = true;
            BtnUpdate.IsEnabled = false;
            ShowUpdateProgress("正在更新…", -1);
            try
            {
                // 进度每来一条就回传一次（Progress<T> 会切回 UI 线程）
                var prog = new Progress<UpdateService.Progress>((p) => ShowUpdateProgress(p.Text, p.Percent));
                var outcome = await UpdateService.ApplyAsync(_sup.BaseDir, latest, prog);
                if (!outcome.Ok)
                {
                    HideUpdateProgress();
                    StatusLine.Text = "更新失败：" + outcome.Error;
                    // 强制态不能「失败也照常用」：提示完退出，下次启动还会再拦
                    if (!askFirst)
                    {
                        MessageBox.Show(
                            "必须更新到 v" + latest + " 才能继续使用，但自动更新失败了：\n\n" + outcome.Error,
                            "必须更新", MessageBoxButton.OK, MessageBoxImage.Stop);
                        Application.Current.Shutdown();
                        return;
                    }
                    MessageBox.Show("更新失败：" + outcome.Error + "\n\n再点一次「检查更新」可以重试。",
                        "检查更新", MessageBoxButton.OK, MessageBoxImage.Warning);
                    return;
                }

                // apply.ps1 已经接手——等本进程退出后装包，装完自己拉起新版。
                // 这里不能再重启自己，否则会跟安装器抢同一个 exe。
                StatusLine.Text = "正在安装 v" + latest + "，启动器会退出并在安装完成后自动重新打开…";
                await Task.Delay(800);
                Application.Current.Shutdown();
                return;
            }
            finally
            {
                _updating = false;
                BtnUpdate.IsEnabled = true;
            }
        }

        /// <summary>进度条 + 一句话。Percent &lt; 0 时走不确定态（解压/备份这种没有百分比的步骤）。</summary>
        private void ShowUpdateProgress(string text, double percent)
        {
            if (!string.IsNullOrEmpty(text)) StatusLine.Text = text;
            UpdateBar.Visibility = Visibility.Visible;
            if (percent < 0)
            {
                UpdateBar.IsIndeterminate = true;
                UpdatePct.Visibility = Visibility.Collapsed;
            }
            else
            {
                UpdateBar.IsIndeterminate = false;
                UpdateBar.Value = Math.Max(0, Math.Min(100, percent));
                UpdatePct.Text = (int)percent + "%";
                UpdatePct.Visibility = Visibility.Visible;
            }
        }

        private void HideUpdateProgress()
        {
            UpdateBar.Visibility = Visibility.Collapsed;
            UpdatePct.Visibility = Visibility.Collapsed;
        }

        /// <summary>更新中关窗口：说清楚关掉也不会中断，让用户自己决定。</summary>
        private void OnClosingDuringUpdate(object sender, System.ComponentModel.CancelEventArgs e)
        {
            if (!_updating) return;
            var ans = MessageBox.Show(
                "更新还在进行。\n\n" +
                "关掉窗口不会中断更新：下载和安装会在后台继续，装完会自动把启动器重新打开。\n\n现在关吗？",
                "更新进行中", MessageBoxButton.YesNo, MessageBoxImage.Warning);
            if (ans != MessageBoxResult.Yes) e.Cancel = true;
        }

        // ── 外观：主题 / 背景图 / 标题栏 ────────────────────────
        private void ApplyAppearance()
        {
            var dark = Appearance.IsDark;
            if (IconMoon != null)
            {
                IconMoon.Visibility = dark ? Visibility.Collapsed : Visibility.Visible;
                IconSun.Visibility = dark ? Visibility.Visible : Visibility.Collapsed;
                BtnTheme.ToolTip = dark ? "切换到浅色模式" : "切换到深色模式";
            }

            var bmp = Appearance.LoadBackdrop();
            if (BackdropImage != null)
            {
                BackdropImage.Source = bmp;
                BackdropImage.Stretch = Appearance.BackdropStretch;
                BackdropImage.Opacity = Appearance.BackdropOpacity;
                if (BackdropScale != null)
                {
                    // 只有「等比裁剪」需要放大一点藏住模糊软边；拉伸 / 完整显示要保留原图边界。
                    var zoom = Appearance.BackdropFit == "fill" ? 1.06 : 1.0;
                    BackdropScale.ScaleX = zoom;
                    BackdropScale.ScaleY = zoom;
                }
                if (BackdropBlurEffect != null) BackdropBlurEffect.Radius = Appearance.BackdropBlur;
                BackdropLayer.Visibility = bmp == null ? Visibility.Collapsed : Visibility.Visible;
            }

            if (_appliedTitleTheme != Appearance.Theme)
            {
                ApplyTitleBar();
                _appliedTitleTheme = Appearance.Theme;
            }
        }

        private string _appliedTitleTheme;

        private void OnAppearanceChanged() => ApplyAppearance();

        private void OnToggleTheme(object sender, RoutedEventArgs e)
        {
            Appearance.SetTheme(Appearance.IsDark ? "light" : "dark");
        }

        private void ApplyTitleBar()
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd == IntPtr.Zero) return;
            int dark = Appearance.IsDark ? 1 : 0;
            // 20 = DWMWA_USE_IMMERSIVE_DARK_MODE（Win10 2004+），老系统用 19
            if (DwmSetWindowAttribute(hwnd, 20, ref dark, sizeof(int)) != 0)
                DwmSetWindowAttribute(hwnd, 19, ref dark, sizeof(int));

            // Win11：把系统标题栏也染成主题色，避免深色界面顶着一根白条
            var bg = Appearance.BaseColor("BgTop");
            var fg = Appearance.BaseColor("Text");
            var line = Appearance.BaseColor("Line");
            int caption = ToColorRef(bg), text = ToColorRef(fg), border = ToColorRef(line);
            DwmSetWindowAttribute(hwnd, 35, ref caption, sizeof(int)); // DWMWA_CAPTION_COLOR
            DwmSetWindowAttribute(hwnd, 36, ref text, sizeof(int));    // DWMWA_TEXT_COLOR
            DwmSetWindowAttribute(hwnd, 34, ref border, sizeof(int));  // DWMWA_BORDER_COLOR
        }

        private static int ToColorRef(Color c) => c.R | (c.G << 8) | (c.B << 16);

        private void HideCaptionIcon()
        {
            // 为标题栏提供透明小图标，避免Windows从大图标回填；大图标仍用于任务栏。
            if (_captionIcon == IntPtr.Zero)
                _captionIcon = CreateIcon(IntPtr.Zero, 16, 16, 1, 32,
                    Enumerable.Repeat((byte)255, 32).ToArray(), new byte[16 * 16 * 4]);
            if (_captionIcon != IntPtr.Zero)
                SendMessage(new WindowInteropHelper(this).Handle, 0x0080, IntPtr.Zero, _captionIcon);
        }

        [DllImport("user32.dll")]
        private static extern IntPtr CreateIcon(IntPtr instance, int width, int height, byte planes, byte bitsPerPixel, byte[] andBits, byte[] xorBits);

        [DllImport("user32.dll")]
        private static extern bool DestroyIcon(IntPtr icon);

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);

        protected override void OnSourceInitialized(EventArgs e)
        {
            base.OnSourceInitialized(e);
            var hwnd = new WindowInteropHelper(this).Handle;

            // 隐藏原生标题栏图标，保留 Window.Icon 供任务栏与窗口切换使用。
            const int GWL_EXSTYLE = -20;
            const int WS_EX_DLGMODALFRAME = 0x00000001;
            SetWindowLong(hwnd, GWL_EXSTYLE, GetWindowLong(hwnd, GWL_EXSTYLE) | WS_EX_DLGMODALFRAME);
            SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0,
                0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020); // 保持大小/位置/层级/焦点，仅刷新边框

            // 常态提权后，非管理员资源管理器的拖拽会被 UIPI 拦掉；放行这三条消息即可
            const uint MSGFLT_ALLOW = 1;
            ChangeWindowMessageFilterEx(hwnd, 0x0233 /* WM_DROPFILES */, MSGFLT_ALLOW, IntPtr.Zero);
            ChangeWindowMessageFilterEx(hwnd, 0x0049 /* WM_COPYGLOBALDATA */, MSGFLT_ALLOW, IntPtr.Zero);
            ChangeWindowMessageFilterEx(hwnd, 0x004A /* WM_COPYDATA */, MSGFLT_ALLOW, IntPtr.Zero);

            ApplyTitleBar();
            _appliedTitleTheme = Appearance.Theme;
        }

        [DllImport("dwmapi.dll", PreserveSig = true)]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
        private static extern int GetWindowLong(IntPtr hwnd, int index);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
        private static extern int SetWindowLong(IntPtr hwnd, int index, int value);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool ChangeWindowMessageFilterEx(IntPtr hwnd, uint msg, uint action, IntPtr changeInfo);

        // ── 导航 ────────────────────────────────────────────────
        private void OnNavChanged(object sender, SelectionChangedEventArgs e)
        {
            var key = (Nav.SelectedItem as NavEntry)?.Key;
            if (string.IsNullOrEmpty(key)) return;

            if (!_pages.TryGetValue(key, out var page))
            {
                try
                {
                    page = CreatePage(key);
                }
                catch (Exception ex)
                {
                    if (!_previewOnly) _sup.SayError("页面创建失败（" + key + "）：" + ex.Message);
                    page = new PlaceholderPage(key, "这一页创建失败了：" + ex.Message);
                }
                _pages[key] = page;
            }
            Host.Content = page;
            if (!_previewOnly && page is IRefreshable r) _ = r.RefreshAsync();
        }

        private UserControl CreatePage(string key)
        {
            switch (key)
            {
                case "状态": return new StatusPage(_sup, _previewOnly, OverviewActions);
                case "人设": return new PersonaPage(_sup);
                case "表情包": return new StickerPage(_sup);
                case "语音发送": return new VoiceSendPage(_sup, _previewOnly);
                case "朋友圈": return new MomentsPage(_sup);
                case "主动与提醒": return new AutomationPage(_sup);
                case "微信桥接": return new BridgePage(_sup);
                case "技能": return new SkillsPage(_sup);
                case "诊断": return new DiagPage(_sup);
                case "特别关注": return new RelationsPage(_sup);
                case "设置": return new SettingsWorkspacePage(_sup);
                default:
                    return new PlaceholderPage(key, "这一页还没做。");
            }
        }

        public void NavigateTo(string key) => GoTo(key);

        private void GoTo(string key)
        {
            var item = Nav.Items.OfType<NavEntry>().FirstOrDefault(x => x.Key == key);
            if (item == null) return;
            Nav.SelectedItem = item;
            Nav.ScrollIntoView(item);
        }

        // ── 总览操作 ────────────────────────────────────────────
        private bool AnythingRunning => _sup.AssistantRunning;

        private async void OnToggle(object sender, RoutedEventArgs e)
        {
            if (_previewOnly || _busy) return;
            _busy = true;
            try
            {
                if (AnythingRunning)
                {
                    BtnToggle.IsEnabled = false;
                    _sup.Say("— 停止中 —");
                    await Task.Run(() => _sup.StopAll());
                    await _sup.StartConfigurationAsync();
                }
                else
                {
                    BtnToggle.IsEnabled = false;
                    _sup.Say("— 启动中 —");
                    await _sup.StartAllAsync(clearRestartHistory: false);
                }
            }
            finally
            {
                BtnToggle.IsEnabled = true;
                _busy = false;
                await RefreshAsync();
            }
        }

        private async void OnRestart(object sender, RoutedEventArgs e)
        {
            if (_previewOnly || _busy) return;
            _busy = true;
            try
            {
                BtnRestart.IsEnabled = false;
                var resumeAssistant = _sup.AssistantRunning;
                _sup.Say("— 重启中 —");
                await Task.Run(() => _sup.StopAll());
                await Task.Delay(600);
                if (resumeAssistant) await _sup.StartAllAsync(clearRestartHistory: false);
                else await _sup.StartConfigurationAsync();
            }
            finally
            {
                BtnRestart.IsEnabled = true;
                _busy = false;
                await RefreshAsync();
            }
        }

        public void OpenDataDir()
        {
            if (_previewOnly) return;
            try
            {
                Directory.CreateDirectory(_sup.DataDir);
                Process.Start(new ProcessStartInfo(_sup.DataDir) { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                _sup.SayWarn("打开数据目录失败：" + ex.Message);
            }
        }

        // ── 刷新 ────────────────────────────────────────────────
        private async Task RefreshAsync()
        {
            if (_previewOnly || _refreshing) return;
            _refreshing = true;
            try
            {
                var s = await _sup.ProbeAsync();

                // 内核每次就绪后查一次：启动时自动迁移了旧记忆就弹一次提示（ack 后不再弹）
                if (!s.NodeReady) _memoryNoticeChecked = false;
                else if (!_memoryNoticeChecked && !s.ConfigurationOnly)
                {
                    _memoryNoticeChecked = true;
                    _ = CheckMemoryImportNoticeAsync();
                }

                DotNode.Fill = s.NodeReady ? (Brush)FindResource("Ok") : (Brush)FindResource(s.NodeUp ? "Warn" : "Idle");
                DotBridge.Fill = s.BrOnline ? (Brush)FindResource("Ok")
                    : (s.NodeUp ? (Brush)FindResource("Warn") : (Brush)FindResource("Idle"));
                DotWechat.Fill = s.BrOnline && s.BrAccountOk ? (Brush)FindResource("Ok")
                    : (s.BrOnline ? (Brush)FindResource("Warn") : (Brush)FindResource("Idle"));

                NodeStateText.Text = s.ConfigurationOnly ? (s.NodeReady ? "配置可编辑 · 助手未启动" : "配置服务未就绪 · 点重启重试") : s.NodeUp ? "服务运行中 · " + s.Port : "助手未启动";
                BridgeStateText.Text = s.BrOnline ? "在线" : (s.NodeUp && !s.ConfigurationOnly ? "连接中" : "未启动");

                var who = string.IsNullOrEmpty(s.BrAccountNick) ? s.BrAccount : s.BrAccountNick;
                WechatStateText.Text = s.BrAccountOk ? "已连接" : (s.BrOnline ? "待确认" : "尚未连接");
                WechatLabel.ToolTip = string.IsNullOrEmpty(who) ? "微信" : "微信 · " + who;
                var toggleLabel = AnythingRunning ? "停止助手" : "启动助手";
                BtnToggle.ToolTip = toggleLabel;
                System.Windows.Automation.AutomationProperties.SetName(BtnToggle, toggleLabel);
                IconPower.Data = Geometry.Parse(AnythingRunning
                    ? "M5 5h14v14H5Z"
                    : "M12 3v9 M6.3 6.3a8 8 0 1 0 11.4 0");

                // 侧栏显示服务状态；底栏只说桥接和需要处理的状态
                var parts = new List<string>();
                if (s.NodeUp && !s.ConfigurationOnly)
                {
                    if (s.BrOnline) parts.Add(s.BrLastSeenSec >= 0 ? $"桥接 {s.BrLastSeenSec} 秒前心跳" : "桥接在线");
                    else parts.Add("桥接离线");
                }
                if (s.NodeUp && !s.ConfigurationOnly && s.ModelState == "unavailable") parts.Add("模型不可用");
                else if (s.NodeUp && s.NeedsKey && !s.HasKey) parts.Add("还没填 Key");
                if (s.StFailed > 0) parts.Add($"发送失败 {s.StFailed}");
                // 更新期间这行归更新流程管，别被两秒一次的刷新覆盖掉
                if (!_updating) StatusLine.Text = parts.Count > 0 ? string.Join(" · ", parts) : "本地运行 · 未启动";

                if (Host.Content is IRefreshable r) await r.RefreshAsync();
            }
            catch (Exception ex)
            {
                StatusLine.Text = "刷新状态出错：" + ex.Message;
            }
            finally { _refreshing = false; }
        }

    }
}
