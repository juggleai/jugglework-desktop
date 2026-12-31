using System;
using System.Drawing;
using System.Linq;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;

static class Host {
    [ComImport,Guid("905a0fef-bc53-11df-8c49-001e4fc686da"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IBufferByteAccess { IntPtr Buffer(); }
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    static void Require(bool ok,string code) { if(!ok) throw new InvalidOperationException(code); }

#if !HANDSFREE_RELEASE
    static byte[] Capture(Form window) {
        int width,height;
        var pixels=Capture(window.Handle,out width,out height);
        Require(width==window.Width && height==window.Height,"SIZE_CHANGED");
        return pixels;
    }
#endif
    internal static GraphicsCaptureItem CaptureItem(IntPtr hwnd) {
        var factory=WindowsRuntimeMarshal.GetActivationFactory(typeof(GraphicsCaptureItem));
        return (GraphicsCaptureItem)NotepadProbe.Item(factory,hwnd.ToInt64());
    }
    internal static byte[] Capture(IntPtr hwnd,out int width,out int height) {
        var item=CaptureItem(hwnd);
        var size=item.Size;
        width=size.Width; height=size.Height;
        Require(width>0 && height>0 && (long)width*height<=16777216,"FRAME_SIZE");
        using(var device=(IDirect3DDevice)NotepadProbe.Device())
        using(var pool=Direct3D11CaptureFramePool.CreateFreeThreaded(device,DirectXPixelFormat.B8G8R8A8UIntNormalized,2,size))
        using(var session=pool.CreateCaptureSession(item)) {
            session.IsCursorCaptureEnabled=false;
            session.StartCapture();
            for(int i=0;i<100;i++) {
                Application.DoEvents();
                Thread.Sleep(20);
                using(var frame=pool.TryGetNextFrame()) {
                    if(frame==null) continue;
                    Require(frame.ContentSize.Width==width && frame.ContentSize.Height==height,"SIZE_CHANGED");
                    var copy=SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface);
                    for(int j=0;j<300 && copy.Status==Windows.Foundation.AsyncStatus.Started;j++) Thread.Sleep(10);
                    using(var bitmap=copy.GetResults()) {
                        var pixels=new byte[width*height*4];
                        var buffer=new Windows.Storage.Streams.Buffer((uint)pixels.Length);
                        bitmap.CopyToBuffer(buffer);
                        Require(buffer.Length==pixels.Length,"BUFFER_SIZE");
                        Marshal.Copy(((IBufferByteAccess)(object)buffer).Buffer(),pixels,0,pixels.Length);
                        GC.KeepAlive(buffer);
                        return pixels;
                    }
                }
            }
        }
        throw new TimeoutException("FRAME_TIMEOUT");
    }

#if !HANDSFREE_RELEASE
    static int Map(int index,int image,int extent,int origin) {
        Require(image>0 && extent>0 && index>=0 && index<image,"OUT_OF_FRAME");
        return checked(origin+(int)((2L*index+1)*extent/(2L*image)));
    }
    static int Absolute(int point,int origin,int extent) {
        return Map(point-origin,extent,65536,0);
    }
    static int Matrix() {
        int count=0;
        foreach(int dpi in new[]{96,120,144,192})
        foreach(int left in new[]{-3840,0,2560}) {
            int top=left<0?-1080:0;
            for(int i=0;i<25;i++) {
                int x=(i%5)*199, y=(i/5)*129;
                int px=Map(x,800,800*dpi/96,left), py=Map(y,520,520*dpi/96,top);
                int ax=Absolute(px,-3840,8960), ay=Absolute(py,-1080,3240);
                Require(Math.Abs((ax*8960L>>16)-3840-left-(x+.5)*dpi/96)<=1 &&
                        Math.Abs((ay*3240L>>16)-1080-top-(y+.5)*dpi/96)<=1,"MAPPING");
                count++;
            }
        }
        return count;
    }
    static Form Tile(Rectangle bounds, Color color) {
        return new Form {FormBorderStyle=FormBorderStyle.None,StartPosition=FormStartPosition.Manual,
            Bounds=bounds,BackColor=color,ShowInTaskbar=false,TopMost=true,AutoScaleMode=AutoScaleMode.None};
    }
    static void PaintNow(Form form) {
        form.Refresh(); Application.DoEvents(); Thread.Sleep(130);
    }
    static void Verify(byte[] pixels,Color color) {
        for(int i=0;i<pixels.Length;i+=4)
            Require(pixels[i]==color.B && pixels[i+1]==color.G && pixels[i+2]==color.R,"PIXEL_MISMATCH");
    }
    static void Probe(Screen screen) {
        var area=screen.WorkingArea;
        var bounds=new Rectangle(area.X+80,area.Y+80,400,300);
        using(var target=Tile(bounds,Color.Blue))
        using(var cover=Tile(bounds,Color.Red)) {
            target.Show(); PaintNow(target);
            var before=Capture(target); Verify(before,Color.Blue);
            cover.Show(); PaintNow(cover);
            for(int i=0;i<25;i++) {
                var p=new Point(20+40*(i%5),15+30*(i/5));
                var mapped=new Point(Map(p.X,200,400,bounds.Left),Map(p.Y,150,300,bounds.Top));
                Require(target.PointToScreen(new Point(2*p.X+1,2*p.Y+1))==mapped && WindowFromPoint(mapped)==cover.Handle,"COVER_OR_DPI");
            }
            Verify(Capture(cover),Color.Red);
            Require(before.SequenceEqual(Capture(target)),"COVER_LEAK");
            target.BackColor=Color.Lime; PaintNow(target);
            Verify(Capture(target),Color.Lime);
            Require(WindowFromPoint(new Point(bounds.Left+200,bounds.Top+150))==cover.Handle,"UNCOVERED");
            Console.WriteLine("dpi={0} bounds={1} physical=25 occluded=120000 fresh=120000",GetDpiForWindow(target.Handle),screen.Bounds);
        }
    }
#endif
    [STAThread] static int Main(string[] args) {
        try {
            Require(SetThreadDpiAwarenessContext(new IntPtr(-4))!=IntPtr.Zero,"DPI_CONTEXT");
            if(args.Length==2 && (args[0]=="serve" || args[0]=="connect")) return PipeRelay.Run(args[0],args[1]);
            if(args.Length!=1) return 2;
            switch(args[0]) {
                case "desktopIdentity": case "desktopActivate":
                case "notepad-text": return ReadOnly.Run(args[0]);
                case "viewControl": case "selectTab": case "visualMap": case "windows": case "snapshot": case "control": return ReadOnly.Run(args[0]);
#if !HANDSFREE_RELEASE
                case "notepad-roundtrip":
                    Console.OutputEncoding=new System.Text.UTF8Encoding(false);
                    try {NotepadProbe.Run(System.IO.Path.GetTempPath(),true);}
                    catch(Exception) {Console.Error.WriteLine("P2:"+NotepadProbe.Stage);return 1;}
                    break;
                case "actControl": case "checklist": case "requestForm": return ReadOnly.Run(args[0]);
                case "probe": foreach(var screen in Screen.AllScreens) Probe(screen); break;
                case "notepad": NotepadProbe.Run(System.IO.Path.GetTempPath()); break;
#endif
                case "display_info":
                    var b=Screen.PrimaryScreen.Bounds;
#if HANDSFREE_RELEASE
                    Console.WriteLine("{{\"width\":{0},\"height\":{1},\"screens\":{2}}}",b.Width,b.Height,Screen.AllScreens.Length); break;
#else
                    Console.WriteLine("{{\"width\":{0},\"height\":{1},\"screens\":{2},\"mappingCases\":{3}}}",b.Width,b.Height,Screen.AllScreens.Length,Matrix()); break;
#endif
                default: return 2;
            }
            return 0;
        } catch(Exception e) {
            if(args.Length>0 && args[0]=="control") Console.Error.WriteLine("P2:CONTROL_FAILED");
            else Console.Error.WriteLine(e);
            return 1;
        }
    }
}
