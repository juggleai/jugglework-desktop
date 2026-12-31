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
            if(plan && app==App.Calculator && GetForegroundWindow()==h)result["inputEpoch"]=InputEpoch(DesktopInput());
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
    // Package metadata comes from the process, never from the request or its caption.
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern int GetPackageFullName(IntPtr process,ref int length,StringBuilder full);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern int GetPackagePathByFullName(string full,ref int length,StringBuilder path);
    [DllImport("kernel32.dll")] static extern int GetPackageId(IntPtr process,ref int length,IntPtr buffer);
    [StructLayout(LayoutKind.Sequential)]
    struct DesktopPackageId {
        public uint reserved,architecture;
        public ulong version;
        public IntPtr name,publisher,resource,publisherId;
    }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
    static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
    static extern uint GetFinalPathNameByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle file,StringBuilder path,uint size,uint flags);

    static bool DesktopPath(string a,string b) { return String.Equals(a,b,StringComparison.OrdinalIgnoreCase); }
    static void CheckDesktopFile(string path) {
        using(var file=CreateFile(path,0x80,7,IntPtr.Zero,3,0,IntPtr.Zero)) {
            var final=new StringBuilder(32768);
            uint n=file.IsInvalid?0:GetFinalPathNameByHandle(file,final,(uint)final.Capacity,0);
            Guard(n>0 && n<final.Capacity && DesktopPath(final.ToString(),@"\\?\"+path),"UNTRUSTED_PATH");
        }
    }

    const string DesktopPublisher="CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US";
    sealed class DesktopSource {
        public string PathName,Full,Publisher,Family,Root;
    }
    static DesktopSource DesktopProcess(int pid,string expectedStart) {
        var p=OpenProcess(0x1000,false,pid);
        Guard(p!=IntPtr.Zero,"STALE_TARGET");
        try {
            long start,exit,kernel,user;
            int n=32768;
            var path=new StringBuilder(n);
            Guard(GetProcessTimes(p,out start,out exit,out kernel,out user) && exit==0 &&
                start.ToString(CultureInfo.InvariantCulture)==expectedStart && QueryFullProcessImageName(p,0,path,ref n),"STALE_TARGET");
            var source=new DesktopSource {PathName=path.ToString()};
            n=256;
            var full=new StringBuilder(n);
            int status=GetPackageFullName(p,ref n,full);
            if(status==15700) return source; // APPMODEL_ERROR_NO_PACKAGE only
            Guard(status==0,"PACKAGE_QUERY");
            source.Full=full.ToString();
            n=256;
            var family=new StringBuilder(n);
            Guard(GetPackageFamilyName(p,ref n,family)==0,"PACKAGE_QUERY");
            source.Family=family.ToString();
            n=4096;
            var buffer=Marshal.AllocHGlobal(n);
            try {
                Guard(GetPackageId(p,ref n,buffer)==0,"PACKAGE_QUERY");
                var id=(DesktopPackageId)Marshal.PtrToStructure(buffer,typeof(DesktopPackageId));
                source.Publisher=Marshal.PtrToStringUni(id.publisher);
            } finally { Marshal.FreeHGlobal(buffer); }
            n=32768;
            var root=new StringBuilder(n);
            Guard(GetPackagePathByFullName(source.Full,ref n,root)==0,"PACKAGE_QUERY");
            source.Root=root.ToString();
            return source;
        } finally { CloseHandle(p); }
    }

    sealed class DesktopBinding {
        public string App,Identity,DocumentKey;
        public bool Persistent;
    }
    static DesktopBinding BindDesktop(DesktopSource source,string cls,DesktopSource host) {
        string path=source.PathName,file=Path.GetFileName(path).ToLowerInvariant();
        string app,package,relative;
        if(file=="notepad.exe" && cls=="Notepad") {
            app="Notepad"; package="Microsoft.WindowsNotepad"; relative=@"Notepad\notepad.exe";
        } else if(file=="mspaint.exe" && (cls=="MSPaintApp" || cls=="WinUIDesktopWin32WindowClass" || cls=="Microsoft.UI.Xaml.Window")) {
            app="Paint"; package="Microsoft.Paint"; relative=@"PaintApp\mspaint.exe";
        } else if(file=="calculatorapp.exe" || file=="calculator.exe") {
            app="Calculator"; package="Microsoft.WindowsCalculator"; relative=file;
        } else throw new InvalidOperationException();

        if(host!=null) Guard(app=="Calculator" && cls=="ApplicationFrameWindow" && host.Full==null &&
            DesktopPath(host.PathName,Path.Combine(Environment.SystemDirectory,"ApplicationFrameHost.exe")),"UNTRUSTED_HOST");
        if(source.Full==null) {
            Guard(app!="Calculator" && DesktopPath(path,Path.Combine(Environment.SystemDirectory,file)),"UNTRUSTED_PATH");
        } else {
            const string suffix="_8wekyb3d8bbwe";
            Guard(source.Family==package+suffix && source.Publisher==DesktopPublisher &&
                source.Full.StartsWith(package+"_",StringComparison.Ordinal) && source.Full.EndsWith(suffix,StringComparison.Ordinal) &&
                Path.GetFileName(source.Full)==source.Full,"UNTRUSTED_PACKAGE");
            string programs=Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            Guard(!String.IsNullOrEmpty(programs) && DesktopPath(source.Root,Path.Combine(programs,"WindowsApps",source.Full)) &&
                DesktopPath(path,Path.Combine(source.Root,relative)),"UNTRUSTED_PATH");
        }
        // Deliberately invalidate approvals on a package update, not on a window restart.
        string material=String.Join("\0","desktop-v1",app,source.Full,source.Publisher,path.ToUpperInvariant(),
            host==null?"":host.PathName.ToUpperInvariant());
        using(var hash=System.Security.Cryptography.SHA256.Create()) {
            return new DesktopBinding {App=app,Persistent=source.Full!=null,
                Identity=BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(material))).Replace("-","").ToLowerInvariant()};
        }
    }
    static string RequestedDocumentKey(Json request,bool allowed,bool required=false) {
        object value;
        if(!request.TryGetValue("documentKey",out value)) {
            Guard(!required,"INVALID_REQUEST");
            return null;
        }
        string key=value as string;
        Guard(allowed && key!=null && key.Length==64 &&
            System.Text.RegularExpressions.Regex.IsMatch(key,@"\A[0-9a-f]{64}\z"),"INVALID_REQUEST");
        return key;
    }
    // Shared with the task stamp sample. Never use captions, names or editor values.
    sealed class NoteIdentity {
        string document,tab;
        readonly HashSet<string> seen=new HashSet<string>();
        internal void Add(string role,string id,string selected,bool usable) {
            if(role!="Document" && role!="TabItem") return;
            Guard(!String.IsNullOrEmpty(id) && seen.Add(id),"DOCUMENT_UNAVAILABLE");
            if(role=="Document") {
                Guard(document==null && usable,"DOCUMENT_UNAVAILABLE");
                document=id;
            } else if(selected!="False") {
                Guard(selected=="True" && tab==null && usable,"DOCUMENT_UNAVAILABLE");
                tab=id;
            }
        }
        internal string Key(Json target) {
            Guard(document!=null && tab!=null,"DOCUMENT_UNAVAILABLE");
            var material=String.Join("\0","note-v1",target["hwnd"],target["pid"],target["start"],document,tab);
            using(var hash=System.Security.Cryptography.SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(material))).Replace("-","").ToLowerInvariant();
        }
        int visited;
        internal void Visit(AutomationElement e,int pid,int depth) {
            Guard(depth<=48 && ++visited<=2048,"DOCUMENT_UNAVAILABLE");
            var c=e.Current;
            Guard(c.ProcessId==pid && !c.IsPassword,"DOCUMENT_UNAVAILABLE");
            var type=c.ControlType;
            if(type==ControlType.Document || type==ControlType.TabItem) {
                var runtime=e.GetRuntimeId();
                Guard(runtime!=null && runtime.Length>0 && runtime.Length<=64,"DOCUMENT_UNAVAILABLE");
                Add(VisualRole(type),pid+":"+c.NativeWindowHandle+":"+String.Join(".",runtime),
                    type==ControlType.TabItem?PatternState(e,SelectionItemPattern.IsSelectedProperty):null,
                    c.IsEnabled && !c.IsOffscreen);
            }
            var walker=TreeWalker.RawViewWalker;
            for(var child=walker.GetFirstChild(e);child!=null;child=walker.GetNextSibling(child)) Visit(child,pid,depth+1);
        }
    }
    static string ObserveDocument(IntPtr h,Json target) {
        controlStage="DOCUMENT_UNAVAILABLE";
        var root=AutomationElement.FromHandle(h);
        Guard(root!=null && root.Current.NativeWindowHandle==h.ToInt32(),"DOCUMENT_UNAVAILABLE");
        var sample=new NoteIdentity();
        sample.Visit(root,(int)target["pid"],0);
        return sample.Key(target);
    }
    static DesktopBinding ObserveDesktop(IntPtr h,Json target) {
        controlStage="STALE_TARGET";
        Verify(h,target);
        Guard(IsWindowEnabled(h) && GetAncestor(h,3)==h,"STALE_TARGET");
        var cls=new StringBuilder(256);
        Guard(GetClassName(h,cls,cls.Capacity)>0,"STALE_TARGET");
        controlStage="UNTRUSTED_APP";
        var source=DesktopProcess((int)target["pid"],(string)target["start"]);
        DesktopSource host=null;
        if(target.ContainsKey("calculatorPid")) {
            host=source;
            source=DesktopProcess((int)target["calculatorPid"],(string)target["calculatorStart"]);
        }
        var binding=BindDesktop(source,cls.ToString(),host);
        CheckDesktopFile(source.PathName);
        if(host!=null) CheckDesktopFile(host.PathName);
        if(binding.App=="Notepad") binding.DocumentKey=ObserveDocument(h,target);
        controlStage="STALE_TARGET";
        Verify(h,target);
        Guard(IsWindowEnabled(h) && GetAncestor(h,3)==h,"STALE_TARGET");
        return binding;
    }
    // Unlike ViewInput, the target may still be in the background.
    static uint DesktopInput() {
        var input=new LastInput{size=8};
        Guard(GetLastInputInfo(ref input),"TAKEOVER");
        return input.time;
    }
    static Json DesktopCommand(Json request,bool activate,Func<IntPtr,Json,DesktopBinding> observe,
        Func<IntPtr> foreground,Func<IntPtr,bool> focus,Func<uint> readInput) {
        controlStage="INVALID_REQUEST";
        var target=(Json)request["target"];
        bool note=String.Equals((string)target["app"],"Notepad",StringComparison.OrdinalIgnoreCase);
        string key=RequestedDocumentKey(request,activate && note,activate && note);
        Guard(request.Count==(activate?3:1)+(key!=null?1:0) && target.Count==(target.ContainsKey("calculatorPid")?7:5),"INVALID_REQUEST");
        var h=new IntPtr(long.Parse((string)target["hwnd"],CultureInfo.InvariantCulture));
        string expected=activate && request.ContainsKey("identity")?request["identity"] as string:null;
        string epoch=activate && request.ContainsKey("inputEpoch")?request["inputEpoch"] as string:null;
        uint parsed;
        Guard(h!=IntPtr.Zero && (!activate || (!String.IsNullOrEmpty(expected) &&
            uint.TryParse(epoch,NumberStyles.None,CultureInfo.InvariantCulture,out parsed) && InputEpoch(parsed)==epoch)),"INVALID_REQUEST");
        if(activate) CheckEpoch(epoch,readInput());
        else epoch=InputEpoch(readInput());
        var before=observe(h,target);
        Guard(note==(before.App=="Notepad") && (!note || before.DocumentKey!=null),"DOCUMENT_UNAVAILABLE");
        if(activate) {
            Guard(expected==before.Identity,"IDENTITY_MISMATCH");
            Guard(!note || key==before.DocumentKey,"DOCUMENT_MISMATCH");
            bool alreadyActive=foreground()==h;
            CheckEpoch(epoch,readInput());
            if(!alreadyActive) {
                bool focused=focus(h);
                CheckEpoch(epoch,readInput());
                Guard(focused,"FOCUS_FAILED");
            }
        }
        var after=observe(h,target);
        Guard(before.Identity==after.Identity && before.Persistent==after.Persistent && before.App==after.App,"IDENTITY_MISMATCH");
        Guard(!note || before.DocumentKey==after.DocumentKey,"DOCUMENT_MISMATCH");
        if(activate) Guard(foreground()==h,"FOCUS_FAILED");
        CheckEpoch(epoch,readInput());
        var result=new Json {{"ok",true},{"app",after.App},{"identity",after.Identity},{"persistent",after.Persistent},{"inputEpoch",epoch}};
        if(note) result["documentKey"]=after.DocumentKey;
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
    static SelectionItemPattern SelectionOf(AutomationElement node) {
        return (SelectionItemPattern)node.GetCurrentPattern(SelectionItemPattern.Pattern);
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
            object result=command=="desktopIdentity" || command=="desktopActivate"?
                DesktopCommand(json.Deserialize<Json>(Input()),command=="desktopActivate",ObserveDesktop,GetForegroundWindow,SetForegroundWindow,DesktopInput):
                command=="visualMap"?VisualMap(json.Deserialize<Json>(Input())):
                command=="viewControl"?ViewControl(json.Deserialize<Json>(Input())):
                command=="selectTab"?SelectTab(json.Deserialize<Json>(Input())):
#if !HANDSFREE_RELEASE
                command=="actControl"?ActControl(json.Deserialize<Json>(Input())):
                command=="checklist"?Checklist(json.Deserialize<Json>(Input()),json):
                command=="requestForm"?RequestForm(json.Deserialize<Json>(Input()),json):
#endif
                command=="windows"?(object)Windows():command=="control"?
                Control(json.Deserialize<Json>(Input())):Snapshot(json.Deserialize<Json>(Input()));
            Console.WriteLine(json.Serialize(result));
            return 0;
        } catch(Exception) {
            if(command=="desktopIdentity" || command=="desktopActivate") {
                Console.Error.WriteLine("P2:"+(command=="desktopIdentity"?"DESKTOP_IDENTITY_":"DESKTOP_ACTIVATE_")+controlStage);
                return 1;
            }
            if(command=="viewControl") { Console.Error.WriteLine("P2:VIEW_CONTROL_"+controlStage); return 1; }
            if(command=="selectTab") { Console.Error.WriteLine("P2:SELECT_TAB_"+controlStage); return 1; }
            if(command=="visualMap") { Console.Error.WriteLine("P2:VISUAL_MAP_"+controlStage); return 1; }
#if !HANDSFREE_RELEASE
            if(command=="actControl") { Console.Error.WriteLine("P2:ACT_CONTROL_"+controlStage); return 1; }
            if(command=="checklist") { Console.Error.WriteLine("P2:CHECKLIST_"+controlStage); return 1; }
            if(command=="requestForm") { Console.Error.WriteLine("P2:REQUEST_"+controlStage); return 1; }
#endif
            if(command=="snapshot") { Console.Error.WriteLine("P2:SNAPSHOT_"+controlStage); return 1; }
            Console.Error.WriteLine(command=="control"?"P2:"+controlStage:
                command=="notepad-text"?"P2:"+NotepadProbe.Stage:"READ_FAILED");
            return 1;
        }
    }
}
