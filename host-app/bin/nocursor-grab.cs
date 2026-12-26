using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace StreamLinkGrabber
{
    class Program
    {
        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd);
        [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
        [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
        [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr h);
        [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr hdcDest, int xDest, int yDest, int w, int h, IntPtr hdcSrc, int xSrc, int ySrc, int rop);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
        [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint iUsage, out IntPtr ppvBits, IntPtr hSection, uint dwOffset);

        [StructLayout(LayoutKind.Sequential)]
        struct BITMAPINFOHEADER
        {
            public int biSize;
            public int biWidth;
            public int biHeight;
            public short biPlanes;
            public short biBitCount;
            public int biCompression;
            public int biSizeImage;
            public int biXPelsPerMeter;
            public int biYPelsPerMeter;
            public int biClrUsed;
            public int biClrImportant;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct BITMAPINFO
        {
            public BITMAPINFOHEADER bmiHeader;
        }

        static volatile bool running = true;

        static void Main(string[] args)
        {
            try { SetProcessDPIAware(); } catch { }

            int sx = args.Length > 0 ? int.Parse(args[0]) : 0;
            int sy = args.Length > 1 ? int.Parse(args[1]) : 0;
            int w  = args.Length > 2 ? Math.Max(64, int.Parse(args[2])) : 1920;
            int h  = args.Length > 3 ? Math.Max(64, int.Parse(args[3])) : 1080;
            int fps = args.Length > 4 ? Math.Max(5, Math.Min(60, int.Parse(args[4]))) : 30;

            // Exit immediately when parent Node process closes stdin
            var stdinThread = new Thread(() =>
            {
                try
                {
                    Stream stdin = Console.OpenStandardInput();
                    byte[] tmp = new byte[16];
                    while (stdin.Read(tmp, 0, tmp.Length) > 0) { }
                }
                catch { }
                running = false;
            });
            stdinThread.IsBackground = true;
            stdinThread.Start();

            IntPtr hdcSrc = GetDC(IntPtr.Zero);
            IntPtr hdcDest = CreateCompatibleDC(hdcSrc);
            BITMAPINFO bmi = new BITMAPINFO();
            bmi.bmiHeader.biSize = Marshal.SizeOf(typeof(BITMAPINFOHEADER));
            bmi.bmiHeader.biWidth = w;
            bmi.bmiHeader.biHeight = -h; // top-down BGRX
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = 0;

            IntPtr bitsPtr;
            IntPtr hBmp = CreateDIBSection(hdcDest, ref bmi, 0, out bitsPtr, IntPtr.Zero, 0);
            IntPtr hOld = SelectObject(hdcDest, hBmp);
            int byteLen = w * h * 4;
            byte[] buf = new byte[byteLen];
            Stream stdout = Console.OpenStandardOutput();
            int intervalMs = Math.Max(15, 1000 / fps);
            var sw = Stopwatch.StartNew();

            try
            {
                while (running)
                {
                    long t0 = sw.ElapsedMilliseconds;
                    // Standard SRCCOPY BitBlt captures the screen framebuffer WITHOUT the hardware cursor sprite,
                    // keeping the real cursor visible on the laptop display while hiding it from the mobile stream.
                    BitBlt(hdcDest, 0, 0, w, h, hdcSrc, sx, sy, 0x00CC0020);
                    Marshal.Copy(bitsPtr, buf, 0, byteLen);
                    stdout.Write(buf, 0, byteLen);
                    stdout.Flush();

                    int spent = (int)(sw.ElapsedMilliseconds - t0);
                    int sleep = intervalMs - spent;
                    if (sleep > 1) Thread.Sleep(sleep);
                }
            }
            catch { }
            finally
            {
                SelectObject(hdcDest, hOld);
                DeleteObject(hBmp);
                DeleteDC(hdcDest);
                ReleaseDC(IntPtr.Zero, hdcSrc);
            }
        }
    }
}
