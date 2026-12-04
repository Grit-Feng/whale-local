using System;
using System.IO;
using System.Windows.Media.Imaging;

namespace WhaleLauncher
{
    /// <summary>只读取明确指定的本地展示素材；形象缺失不能影响微信或对话功能。</summary>
    public static class IpArtwork
    {
        public const string RelativePath = "assets/branding/ip-character.png";

        public static BitmapImage Load(string applicationRoot)
        {
            try
            {
                var file = Path.Combine(applicationRoot, "assets", "branding", "ip-character.png");
                var info = new FileInfo(file);
                if (!info.Exists || info.Length == 0 || info.Length > 20 * 1024 * 1024) return null;
                using var input = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                var bitmap = new BitmapImage();
                bitmap.BeginInit();
                bitmap.CacheOption = BitmapCacheOption.OnLoad;
                bitmap.DecodePixelWidth = 800;
                bitmap.StreamSource = input;
                bitmap.EndInit();
                bitmap.Freeze();
                return bitmap;
            }
            catch
            {
                // 占用、损坏或替换中的图片都显示占位；不读取其它角色图作替代。
                return null;
            }
        }
    }
}
