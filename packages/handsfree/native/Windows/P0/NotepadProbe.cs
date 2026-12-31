using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

public static class NotepadProbe {
    [ComImport, Guid("3628e81b-3cac-4c60-b7f4-23ce0e0c3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICaptureInterop {
        IntPtr CreateForWindow(IntPtr hwnd, ref Guid iid);
    }
    [DllImport("d3d11.dll", PreserveSig=false)]
    static extern void D3D11CreateDevice(IntPtr adapter,int driver,IntPtr software,int flags,IntPtr levels,int count,int sdk,out IntPtr device,out int feature,out IntPtr context);
    [DllImport("d3d11.dll", PreserveSig=false)]
    static extern IntPtr CreateDirect3D11DeviceFromDXGIDevice(IntPtr device);
    static object Wrap(IntPtr p) {
        try { return Marshal.GetObjectForIUnknown(p); } finally { Marshal.Release(p); }
    }
    public static object Device() {
        IntPtr device, context, dxgi;
        int feature;
        D3D11CreateDevice(IntPtr.Zero,1,IntPtr.Zero,32,IntPtr.Zero,0,7,out device,out feature,out context);
        Marshal.Release(context);
        var iid = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
        int hr = Marshal.QueryInterface(device,ref iid,out dxgi);
        Marshal.Release(device);
        Marshal.ThrowExceptionForHR(hr);
        try { return Wrap(CreateDirect3D11DeviceFromDXGIDevice(dxgi)); } finally { Marshal.Release(dxgi); }
    }
    public static object Item(object factory,long target) {
        var iid = new Guid("79c3f95b-31f7-4ec2-a464-632ef5d30760");
        return Wrap(((ICaptureInterop)factory).CreateForWindow(new IntPtr(target),ref iid));
    }
    [StructLayout(LayoutKind.Explicit, Size=40)]
    struct Input {
        [FieldOffset(0)] public uint type;
        [FieldOffset(8)] public ushort vk;
        [FieldOffset(10)] public ushort scan;
        [FieldOffset(12)] public uint flags;
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("kernel32.dll")] static extern bool IsWow64Process2(IntPtr process, out ushort machine, out ushort native);

    static void Check(bool ok, string reason) {
        if (!ok) throw new InvalidOperationException(reason);
    }
    static void CheckArm(Process process) {
        ushort machine, native;
        Check(IsWow64Process2(process.Handle, out machine, out native) && machine == 0 && native == 0xaa64, "NOT_NATIVE_ARM64");
    }
    static AutomationElement Editor(IntPtr hwnd, string marker) {
        var window = AutomationElement.FromHandle(hwnd);
        if (!window.Current.Name.Contains(marker)) return null;
        var process = Process.GetProcessById(window.Current.ProcessId);
        Check(process.ProcessName.Equals("Notepad", StringComparison.OrdinalIgnoreCase), "NOT_NOTEPAD");
        CheckArm(process);
        var editor = AutomationElement.FocusedElement;
        if (editor == null || editor.Current.ProcessId != process.Id || editor.Current.IsPassword ||
            editor.Current.ControlType != ControlType.Document || !editor.Current.HasKeyboardFocus) return null;
        return editor;
    }
    static string Read(AutomationElement editor) {
        var text = (TextPattern)editor.GetCurrentPattern(TextPattern.Pattern);
        return text.DocumentRange.GetText(4096).Replace("\r\n","\n").Replace('\r','\n').TrimEnd('\n');
    }
#if !HANDSFREE_RELEASE
    public const string Sample = "JuggleWork ARM64 \u4e2d\u6587\u8f93\u5165\u9a8c\u8bc1\uff1a\u4f60\u597d\uff0c\u4e16\u754c\uff01\ud83d\ude00";
#endif
    public static string Stage="ARM64_REQUIRED";
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    public static long Run(string temp, bool capture=false,string custom=null,System.Collections.Generic.Dictionary<string,object> target=null) {
        CheckArm(Process.GetCurrentProcess());
#if HANDSFREE_RELEASE
        string expected=custom;
#else
        string expected=custom??Sample;
#endif
        Stage="INVALID_TEXT";
        Check(!String.IsNullOrWhiteSpace(expected)&&expected.Length<=1024&&!expected.EndsWith("\n"),Stage);
        foreach(char c in expected)Check(!Char.IsControl(c)||c=='\n',Stage);
        Stage="TEMP_CREATE_FAILED";
        var marker = "JW-P0-" + Guid.NewGuid().ToString("N");
        IntPtr selected=IntPtr.Zero;
        if(target!=null){
            Stage="STALE_TARGET";
            selected=new IntPtr(long.Parse((string)target["hwnd"]));
            ReadOnly.Verify(selected,target);
            Check(String.Equals((string)target["app"],"Notepad",StringComparison.OrdinalIgnoreCase),Stage);
            marker=(string)target["title"];
            SetForegroundWindow(selected);
        }else{
        var path = Path.Combine(temp, marker + ".txt");
        using (File.Open(path, FileMode.CreateNew, FileAccess.Write)) {}
        Stage="NOTEPAD_LAUNCH_FAILED";
        Process.Start(Path.Combine(Environment.SystemDirectory,"notepad.exe"), "\"" + path + "\"");
        }
        Stage="FOCUS_NOT_ACQUIRED";
        var timer = Stopwatch.StartNew();
        IntPtr hwnd = IntPtr.Zero;
        AutomationElement editor = null;
        while (timer.ElapsedMilliseconds < 10000) {
            Thread.Sleep(120);
            hwnd = GetForegroundWindow();
            if (hwnd == IntPtr.Zero || (target!=null&&hwnd!=selected)) continue;
            try { editor = Editor(hwnd, marker); } catch (ElementNotAvailableException) { continue; }
            if (editor != null) break;
        }
        Check(editor != null, "NO_FOCUSED_TEST_DOCUMENT");
        if(target!=null)ReadOnly.Verify(hwnd,target);
        Stage="DOCUMENT_NOT_EMPTY";
        Check(Read(editor)=="",Stage);
        int w=0,h=0;
        Stage="CAPTURE_BEFORE_FAILED";
        var before=capture?Host.Capture(hwnd,out w,out h):null;
        Stage="TARGET_OR_FOCUS_CHANGED";
        var keys = new Input[expected.Length*2];
        for (int i=0;i<keys.Length;i++) {
            char c=expected[i/2];
            uint up=(uint)(2*(i%2));
            keys[i]=c=='\n'?new Input {type=1,vk=13,flags=up}:new Input {type=1,scan=c,flags=4+up};
        }
        if(target!=null)ReadOnly.Verify(hwnd,target);
        Check(Read(editor)=="" && Automation.Compare(editor, Editor(hwnd, marker)), "STALE_TARGET");
        foreach (int key in new[]{1,2,16,17,18,27,91,92}) Check(GetAsyncKeyState(key)>=0, "USER_INPUT");
        Check(GetForegroundWindow()==hwnd, "LOST_FOCUS");
        Stage="INPUT_INCOMPLETE";
        Check(SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(Input)))==keys.Length, "PARTIAL_INPUT_DO_NOT_RETRY");
        Stage="READBACK_FAILED";
        timer.Restart();
        while (timer.ElapsedMilliseconds < 4000) {
            Thread.Sleep(100);
            Stage="FOCUS_LOST_AFTER_INPUT";
            var current = Editor(hwnd, target==null?marker:"");
            Check(current!=null && Automation.Compare(editor,current) && GetForegroundWindow()==hwnd, "LOST_TARGET_AFTER_WRITE");
            Stage="READBACK_FAILED";
            if (Read(current)==expected) {
                if(capture){
                    Thread.Sleep(200);
                    var verified=Editor(hwnd,target==null?marker:"");
                    Check(verified!=null && Automation.Compare(editor,verified) && Read(verified)==expected && GetForegroundWindow()==hwnd,"STALE_BEFORE_CAPTURE");
                    int width,height;
                    Stage="CAPTURE_AFTER_FAILED";
                    var after=Host.Capture(hwnd,out width,out height);
                    Stage="CAPTURE_TARGET_CHANGED";
                    verified=Editor(hwnd,target==null?marker:"");
                    Check(verified!=null && Automation.Compare(editor,verified) && GetForegroundWindow()==hwnd && w==width && h==height,"STALE_AFTER_CAPTURE");
                    var actual=Read(verified);
                    Check(actual==expected,"STALE_AFTER_CAPTURE");
                    Stage="IMAGE_VERIFICATION_FAILED";
                    var rect=verified.Current.BoundingRectangle;
                    RECT bounds;
                    Check(DwmGetWindowAttribute(hwnd,9,out bounds,16)==0 && bounds.right-bounds.left==w && bounds.bottom-bounds.top==h,"GEOMETRY_CHANGED");
                    int left=Math.Max(0,(int)rect.Left-bounds.left),top=Math.Max(0,(int)rect.Top-bounds.top);
                    int right=Math.Min(w,(int)rect.Right-bounds.left),bottom=Math.Min(h,(int)rect.Bottom-bounds.top);
                    int changed=0, minX=w,maxX=0;
                    for(int y=top;y<bottom;y++)for(int x=left;x<right;x++){
                        int p=(y*w+x)*4;
                        if(Math.Abs(before[p]-after[p])+Math.Abs(before[p+1]-after[p+1])+Math.Abs(before[p+2]-after[p+2])>120){changed++;minX=Math.Min(minX,x);maxX=Math.Max(maxX,x);}
                    }
                    Check(custom!=null?changed>0:changed>100 && maxX-minX>80,"NO_EDITOR_CHANGE");
                    var result=new System.Collections.Generic.Dictionary<string,object>{{"verifiedText",actual},{"changedEditorPixels",changed},{"events",keys.Length}};
                    ReadOnly.AddImage(result,after,w,h);
                    Check(result.ContainsKey("png"),"PNG_FAILED");
                    Console.WriteLine(new System.Web.Script.Serialization.JavaScriptSerializer{MaxJsonLength=8388608}.Serialize(result));
                } else if(custom!=null) Console.WriteLine(new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(new {verifiedText=Read(current),events=keys.Length}));
#if !HANDSFREE_RELEASE
                else Console.WriteLine("PASS nativeARM64=true events={0} UIA.TextPattern exact=true utf16={1} readbackMs={2}", keys.Length, expected.Length, timer.ElapsedMilliseconds);
#endif
                return hwnd.ToInt64();
            }
        }
        throw new InvalidOperationException("READBACK_MISMATCH_DO_NOT_RETRY");
    }
    struct RECT {public int left,top,right,bottom;}
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attr,out RECT rect,int size);
}
