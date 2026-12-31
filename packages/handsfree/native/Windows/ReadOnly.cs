using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Json = System.Collections.Generic.Dictionary<string,object>;

static partial class ReadOnly {
    delegate bool Visitor(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit,IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,int flags);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder title,int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attr,out int value,int size);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access,bool inherit,int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr p,out long start,out long exit,out long kernel,out long user);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p,int flags,StringBuilder path,ref int size);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process,int access,out IntPtr token);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token,int kind,IntPtr buffer,int size,out int length);

    static string Permission(IntPtr process) {
        IntPtr token;
        if(!OpenProcessToken(process,8,out token)) throw new UnauthorizedAccessException();
        try {
            var buffer=Marshal.AllocHGlobal(256);
            try {
                int length;
                // TokenUser, TokenIntegrityLevel both start with SID_AND_ATTRIBUTES.
                if(!GetTokenInformation(token,1,buffer,256,out length)) throw new UnauthorizedAccessException();
                string user=new SecurityIdentifier(Marshal.ReadIntPtr(buffer)).Value;
                if(!GetTokenInformation(token,25,buffer,256,out length)) throw new UnauthorizedAccessException();
                return user+":"+new SecurityIdentifier(Marshal.ReadIntPtr(buffer)).Value;
            } finally { Marshal.FreeHGlobal(buffer); }
        } finally { CloseHandle(token); }
    }
    static string permission;
    static Json Identify(IntPtr h) {
        int pid,cloaked;
        if(h==IntPtr.Zero || GetAncestor(h,2)!=h || !IsWindowVisible(h) || IsIconic(h) ||
           DwmGetWindowAttribute(h,14,out cloaked,4)!=0 || cloaked!=0 || GetWindowThreadProcessId(h,out pid)==0) return null;
        var p=OpenProcess(0x1000,false,pid);
        if(p==IntPtr.Zero) return null;
        try {
            long start,exit,kernel,user;
            int size=32768,owner;
            var path=new StringBuilder(size);
            var title=new StringBuilder(1026);
            if(Permission(p)!=permission || !GetProcessTimes(p,out start,out exit,out kernel,out user) ||
               !QueryFullProcessImageName(p,0,path,ref size)) return null;
            int n=GetWindowText(h,title,title.Capacity);
            if(n==0 || n>1024 || GetWindowThreadProcessId(h,out owner)==0 || owner!=pid) return null;
            var result=new Json {{"hwnd",h.ToInt64().ToString(CultureInfo.InvariantCulture)}, {"pid",pid},
                {"start",start.ToString(CultureInfo.InvariantCulture)}, {"title",title.ToString()},
                {"app",Path.GetFileNameWithoutExtension(path.ToString())}};
            if(String.Equals(path.ToString(),Path.Combine(Environment.SystemDirectory,"ApplicationFrameHost.exe"),StringComparison.OrdinalIgnoreCase)){
                int child=HostedCalculator(h);
                if(child!=0){
                    var process=OpenProcess(0x1000,false,child);
                    if(process==IntPtr.Zero)return null;
                    try {
                        if(!Permission(process).StartsWith(permission.Split(':')[0]+":",StringComparison.Ordinal)||!GetProcessTimes(process,out start,out exit,out kernel,out user))return null;
                        result["app"]="CalculatorApp";result["calculatorPid"]=child;result["calculatorStart"]=start.ToString(CultureInfo.InvariantCulture);
                    } finally {CloseHandle(process);}
                }
            }
            return result;
        } catch(UnauthorizedAccessException) { return null; }
        finally { CloseHandle(p); }
    }
    static List<Json> Windows() {
        var list=new List<Json>();
        EnumWindows(delegate(IntPtr h,IntPtr data) {
            var w=Identify(h);
            if(w!=null) list.Add(w);
            return list.Count<250;
        },IntPtr.Zero);
        return list;
    }
    internal static void Verify(IntPtr h,Json request) {
        var actual=Identify(h);
        if(actual==null || actual.ContainsKey("calculatorPid")!=request.ContainsKey("calculatorPid")) throw new InvalidOperationException();
        foreach(var field in actual)
            if(!field.Value.Equals(request[field.Key])) throw new InvalidOperationException();
    }

    static string Limit(string s,int max) {
        if(String.IsNullOrEmpty(s)) return "";
        int n=Math.Min(max,s.Length);
        if(Char.IsHighSurrogate(s[n-1])) n--;
        return s.Substring(0,n);
    }
    static string VisualRole(ControlType type) {
        string code=type==null?null:type.ProgrammaticName;
        const string prefix="ControlType.";
        return code!=null && code.StartsWith(prefix,StringComparison.Ordinal) && code.Length>prefix.Length ? code.Substring(prefix.Length):"Unknown";
    }
    sealed class Tree {
        public readonly List<Json> Elements=new List<Json>();
        public readonly List<AutomationElement> Nodes=new List<AutomationElement>();
        public bool Safe=true;
        public bool Complete=true;
        readonly TreeWalker walker=TreeWalker.RawViewWalker;
        int visited;
        int remaining=16384;
        readonly int calculatorPid;
        readonly bool plan;
        public bool HasEdit;
        readonly bool visual;
        readonly bool folderMap;
        internal int UnknownCount;
        public Tree(IntPtr h,int pid,Json target,bool plan=false,bool visual=false) {
            this.visual=visual;
            folderMap=visual && String.Equals((string)target["app"],"explorer",StringComparison.OrdinalIgnoreCase);
            this.plan=plan;
            if(target.ContainsKey("calculatorPid"))calculatorPid=(int)target["calculatorPid"];
            if(visual) controlStage="TREE_ROOT";
            var root=AutomationElement.FromHandle(h);
            if(visual) controlStage="TREE_OWNER";
            if(root.Current.ProcessId!=pid || root.Current.NativeWindowHandle!=h.ToInt32()) throw new InvalidOperationException();
            Visit(root,null,0,pid);
            // A document range can include text from nested fields.
            if(!Safe || (plan && HasEdit)) foreach(var node in Elements) node.Remove("text");
            if(plan) Guard(Safe && Complete,"UNSAFE_TREE");
        }
        void Visit(AutomationElement e,string parent,int depth,int pid,bool inEdit=false) {
            visited++;
            if(visual) controlStage="TREE_PROCESS";
            var info=e.Current;
            if(info.ProcessId!=pid && (calculatorPid==0 || info.ProcessId!=calculatorPid)) { Complete=Safe=false; return; }
            if(visual) controlStage="TREE_ROLE";
            var type=info.ControlType;
            if(visual) controlStage="TREE_SECRET";
            bool secret=info.IsPassword;
            if(visual) controlStage="TREE_NAME";
            string name=secret?"":info.Name;
            if(visual) controlStage="TREE_ID";
            if(type==ControlType.Edit || type==ControlType.Document) {
                string label=(name+" "+info.AutomationId).ToLowerInvariant();
                secret |= label.Contains("password") || label.Contains("passcode") || label.Contains("passwd") || label.Contains("\u5bc6\u7801");
            }
            if(type==ControlType.Edit) HasEdit=inEdit=true;
            if(visual) {
                Guard(!secret,"UNSAFE_TREE");
                controlStage="TREE_LABEL";
                CheckLabel(name); CheckLabel(info.AutomationId);
                inEdit |= type==ControlType.Document;
            }
            if(visual) controlStage="TREE_TYPENAME";
            string role=VisualRole(type);
            if(role=="Unknown") { Guard(folderMap && depth>0,"UNSAFE_TREE"); UnknownCount++; inEdit=true; }
            string id="e"+(Elements.Count+1);
            var node=new Json {{"id",id},{"role",role},
                {"name",secret?"[REDACTED]":(plan || visual) && inEdit?"":Limit(name,256)}};
            if(parent!=null) node["parent"]=parent;
            Elements.Add(node);
            Nodes.Add(e);
            if(secret) { Safe=false; return; }
            if(depth>=48) { Complete=Safe=false; return; }
            if(visual) controlStage="TREE_CHILD";
            for(var child=walker.GetFirstChild(e);child!=null;child=walker.GetNextSibling(child)) {
                if(visited>=250) { Complete=Safe=false; return; }
                Visit(child,id,depth+1,pid,inEdit);
                if(visual) controlStage="TREE_SIBLING";
            }
            object pattern;
            if(!visual && Safe && !(plan && HasEdit) && remaining>0 && type==ControlType.Document && e.TryGetCurrentPattern(TextPattern.Pattern,out pattern)) {
                var text=Limit(((TextPattern)pattern).DocumentRange.GetText(remaining),remaining);
                node["text"]=text;
                remaining-=text.Length;
            }
        }
    }
    internal static void AddImage(Json result,byte[] pixels,int width,int height) {
        var pin=GCHandle.Alloc(pixels,GCHandleType.Pinned);
        try {
            using(var bitmap=new Bitmap(width,height,width*4,PixelFormat.Format32bppPArgb,pin.AddrOfPinnedObject()))
            using(var stream=new MemoryStream()) {
                bitmap.Save(stream,ImageFormat.Png);
                if(stream.Length>4*1024*1024) return;
                result["png"]=Convert.ToBase64String(stream.GetBuffer(),0,(int)stream.Length);
                result["width"]=width;
                result["height"]=height;
            }
        } finally { pin.Free(); }
    }
    static Json Snapshot(Json request) {
        var h=new IntPtr(long.Parse((string)request["hwnd"],CultureInfo.InvariantCulture));
        bool image=(bool)request["image"];
        int pid=(int)request["pid"];
        object flag;
        bool control=request.TryGetValue("control",out flag) && true.Equals(flag);
        bool plan=control && request.TryGetValue("plan",out flag) && true.Equals(flag);
        // Only the immediate, image-free post-type read can propose a new caption.
        // Verify every other window field before inspecting the UIA tree.
        bool postType=request.ContainsKey("typedIdentity");
        controlStage="STALE_TARGET";
        if(postType) {
            Guard(plan && !image,"INVALID_REQUEST");
            var actual=Identify(h);
            Guard(actual!=null,"STALE_TARGET");
            request["title"]=actual["title"];
        }
        Verify(h,request);
        Guard(!String.Equals((string)request["app"],"JWChecklist",StringComparison.OrdinalIgnoreCase) &&
              !String.Equals((string)request["app"],"JWRequest",StringComparison.OrdinalIgnoreCase),"APP_DENIED");
        var app=control?TargetApp(h,request):App.Denied;
        if(control) Guard(app!=App.Denied,"APP_DENIED");
        Guard(!postType || app!=App.Calculator,"APP_DENIED");
        controlStage="TREE_FAILED";
        var tree=new Tree(h,pid,request,plan);
        var result=new Json();
        if(image && tree.Safe && !(plan && tree.HasEdit)) {
            Verify(h,request);
            int width,height;
            var pixels=Host.Capture(h,out width,out height);
            Verify(h,request);
            tree=new Tree(h,pid,request,plan);
            if(tree.Safe && !(plan && tree.HasEdit)) AddImage(result,pixels,width,height);
        }
        result["elements"]=tree.Elements;
        if(control) {
            result["stamp"]=Describe(h,request,tree,app,plan?result:null);
            if(plan) result["foreground"]=GetForegroundWindow()==h;
            if(postType) {
                controlStage="EDITOR_CHANGED";
                int i=tree.Elements.FindIndex(n=>n.ContainsKey("identity") && n["identity"].Equals(request["typedIdentity"]));
                Guard(i>=0 && Editor(app,tree.Nodes[i].Current.ControlType),"EDITOR_CHANGED");
                var editor=tree.Nodes[i];
                Focused(h,editor);
                bool writable;
                string expected=(string)request["typedText"];
                Guard(!String.IsNullOrEmpty(expected) && EditorText(editor,out writable)==expected && writable,"TEXT_CHANGED");
                Focused(h,editor);
                result["verifiedTitle"]=request["title"];
            }
        }
        controlStage="STALE_TARGET";
        Verify(h,request);
        return result;
    }
    static string Input() {
        var line=new StringBuilder();
        for(int c;(c=Console.Read())!=-1 && c!='\n';) {
            if(line.Length>=16384) throw new InvalidDataException();
            line.Append((char)c);
        }
        return line.ToString();
    }
    public static int Run(string command) {
        try {
            Console.InputEncoding=new UTF8Encoding(false,true);
            Console.OutputEncoding=new UTF8Encoding(false);
            using(var self=Process.GetCurrentProcess()) permission=Permission(self.Handle);
            var json=new JavaScriptSerializer { MaxJsonLength=8*1024*1024, RecursionLimit=8 };
            if(command=="notepad-text"){
                var request=json.Deserialize<Json>(Input());
                NotepadProbe.Run(Path.GetTempPath(),(bool)request["image"],(string)request["text"],request["target"] as Json);
                return 0;
            }
            object result=command=="visualMap"?VisualMap(json.Deserialize<Json>(Input())):
                command=="viewControl"?ViewControl(json.Deserialize<Json>(Input())):
                command=="actControl"?ActControl(json.Deserialize<Json>(Input())):
                command=="selectTab"?SelectTab(json.Deserialize<Json>(Input())):
                command=="checklist"?Checklist(json.Deserialize<Json>(Input()),json):
                command=="requestForm"?RequestForm(json.Deserialize<Json>(Input()),json):
                command=="windows"?(object)Windows():command=="control"?
                Control(json.Deserialize<Json>(Input())):Snapshot(json.Deserialize<Json>(Input()));
            Console.WriteLine(json.Serialize(result));
            return 0;
        } catch(Exception) {
            if(command=="viewControl") { Console.Error.WriteLine("P2:VIEW_CONTROL_"+controlStage); return 1; }
            if(command=="actControl") { Console.Error.WriteLine("P2:ACT_CONTROL_"+controlStage); return 1; }
            if(command=="selectTab") { Console.Error.WriteLine("P2:SELECT_TAB_"+controlStage); return 1; }
            if(command=="visualMap") { Console.Error.WriteLine("P2:VISUAL_MAP_"+controlStage); return 1; }
            if(command=="checklist") { Console.Error.WriteLine("P2:CHECKLIST_"+controlStage); return 1; }
            if(command=="requestForm") { Console.Error.WriteLine("P2:REQUEST_"+controlStage); return 1; }
            if(command=="snapshot") { Console.Error.WriteLine("P2:SNAPSHOT_"+controlStage); return 1; }
            Console.Error.WriteLine(command=="control"?"P2:"+controlStage:
                command=="notepad-text"?"P2:"+NotepadProbe.Stage:"READ_FAILED");
            return 1;
        }
    }
}
