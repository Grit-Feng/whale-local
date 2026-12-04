using System;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace WhaleLauncher
{
    /// <summary>离屏只渲染真实控件，不触发窗口 Loaded、服务探测或自动更新。</summary>
    public static class PreviewRenderer
    {
        private static string _tracePath;

        private static void Trace(string text)
        {
            try { File.AppendAllText(_tracePath, DateTime.Now.ToString("HH:mm:ss.fff") + "  " + text + Environment.NewLine, Encoding.UTF8); }
            catch { }
        }

        public static async Task RunAsync(string output, double scale, int navIndex)
        {
            MainWindow win = null;
            try
            {
                var full = Path.GetFullPath(output);
                var directory = Path.GetDirectoryName(full) ?? ".";
                var previewRoot = Path.Combine(directory, ".preview-runtime");
                Directory.CreateDirectory(previewRoot);
                _tracePath = Path.Combine(previewRoot, "render-preview.log");
                Trace("start scale=" + scale + " nav=" + navIndex);

                Appearance.Load(Path.Combine(previewRoot, "data", "launcher-ui.json"));
                Appearance.ApplyTheme();
                win = new MainWindow(previewOnly: true, baseDirectoryOverride: previewRoot);
                if (navIndex >= 0 && navIndex < win.Nav.Items.Count) win.Nav.SelectedIndex = navIndex;

                // 不调用 Show：真实页面的 Loaded 会启动配置/联系人/设备读取。
                var surface = (FrameworkElement)win.Content;
                var width = win.Width;
                var height = win.Height;
                surface.Width = width;
                surface.Height = height;
                surface.Measure(new Size(width, height));
                surface.Arrange(new Rect(0, 0, width, height));
                surface.UpdateLayout();
                await Application.Current.Dispatcher.InvokeAsync(() => { }, DispatcherPriority.Render);

                scale = Math.Clamp(scale, 0.5, 3.0);
                var bitmap = new RenderTargetBitmap((int)Math.Round(width * scale), (int)Math.Round(height * scale), 96 * scale, 96 * scale, PixelFormats.Pbgra32);
                bitmap.Render(surface);
                var encoder = new PngBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(bitmap));
                using (var file = File.Create(full)) encoder.Save(file);
                Trace("saved " + width + "x" + height);
                win.Close();
                Application.Current.Shutdown();
            }
            catch (Exception ex)
            {
                Trace("FAILED: " + ex);
                try { win?.Close(); } catch { }
                Application.Current?.Shutdown(3);
            }
        }
    }
}
