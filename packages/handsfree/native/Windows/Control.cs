using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using Json = System.Collections.Generic.Dictionary<string,object>;

static partial class ReadOnly {
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern int GetPackageFamilyName(IntPtr process,ref int length,StringBuilder family);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int size);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Bounds bounds);
    [DllImport("user32.dll")] static extern bool GetScrollInfo(IntPtr h,int bar,ref ScrollInfo info);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,IntPtr w,IntPtr l,uint flags,uint ms,out IntPtr result);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern uint SendInput(uint count,Event[] events,int size);
    struct Bounds { public int left,top,right,bottom; }
    struct ScrollInfo { public int size,mask,min,max,page,pos,track; }
    // 64-bit INPUT union (x64 / ARM64).
    [StructLayout(LayoutKind.Explicit,Size=40)]
    struct Event {
        [FieldOffset(0)] public uint kind;
        [FieldOffset(8)] public ushort vk;
        [FieldOffset(10)] public ushort scan;
        [FieldOffset(12)] public uint keyFlags;
        [FieldOffset(16)] public int delta;
        [FieldOffset(20)] public uint mouseFlags;
    }
    enum App { Denied, Notepad, Calculator,
#if !HANDSFREE_RELEASE
        Fixture
#endif
    }
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,Visitor visitor,IntPtr data);
    static int HostedCalculator(IntPtr frame) {
        int found=0;
        EnumChildWindows(frame,delegate(IntPtr child,IntPtr unused){
            int pid;
            if(!IsWindowVisible(child)||GetAncestor(child,2)!=frame||GetWindowThreadProcessId(child,out pid)==0)return true;
            var cls=new StringBuilder(128);
            GetClassName(child,cls,cls.Capacity);
            if(cls.ToString()!="Windows.UI.Core.CoreWindow")return true;
            if(found!=0||AllowedApp(child,pid)!=App.Calculator){found=0;return false;}
            found=pid;return true;
        },IntPtr.Zero);
        return found;
    }
    static App TargetApp(IntPtr h,Json target){
        if(target.ContainsKey("calculatorPid"))return HostedCalculator(h)==(int)target["calculatorPid"]?App.Calculator:App.Denied;
        return AllowedApp(h,(int)target["pid"]);
    }
    static string controlStage="INVALID_REQUEST";
    static void Guard(bool ok,string code) {
        if(!ok) { controlStage=code; throw new InvalidOperationException(); }
    }
    static App AllowedApp(IntPtr h,int pid) {
        var p=OpenProcess(0x1000,false,pid);
        if(p==IntPtr.Zero) return App.Denied;
        try {
            int n=32768;
            var path=new StringBuilder(n);
            if(!QueryFullProcessImageName(p,0,path,ref n)) return App.Denied;
            string full=path.ToString(), file=Path.GetFileName(full).ToLowerInvariant();
            var name=new StringBuilder(256);
            if(GetClassName(h,name,name.Capacity)==0) return App.Denied;
#if !HANDSFREE_RELEASE
            if(file=="jwcontrolfixture.exe" && String.Equals(full,Environment.GetEnvironmentVariable("JW_CUA_FIXTURE_PATH"),StringComparison.OrdinalIgnoreCase) && name.ToString().StartsWith("WindowsForms10.Window.",StringComparison.Ordinal)) return App.Fixture;
#endif
            n=256;
            var family=new StringBuilder(n);
            bool packaged=GetPackageFamilyName(p,ref n,family)==0;
            if(file=="notepad.exe" && name.ToString()=="Notepad" &&
               (String.Equals(full,Path.Combine(Environment.SystemDirectory,file),StringComparison.OrdinalIgnoreCase) ||
                (packaged && family.ToString()=="Microsoft.WindowsNotepad_8wekyb3d8bbwe"))) return App.Notepad;
            if(packaged && family.ToString()=="Microsoft.WindowsCalculator_8wekyb3d8bbwe" &&
               (file=="calculatorapp.exe" || file=="calculator.exe")) return App.Calculator;
            return App.Denied;
        } finally { CloseHandle(p); }
    }
    static bool Usable(AutomationElement e) {
        var c=e.Current;
        var r=c.BoundingRectangle;
        return c.IsEnabled && !c.IsOffscreen && !c.IsPassword && r.Width>0 && r.Height>0;
    }
    static bool ButtonAllowed(App app,AutomationElement e) {
        var c=e.Current;
        if(c.ControlType!=ControlType.Button) return false;
#if !HANDSFREE_RELEASE
        if(app==App.Fixture) return c.Name=="Verify";
#endif
        return app==App.Calculator && Regex.IsMatch(c.AutomationId,@"\A(?:num[0-9]|plus|minus|multiply|divide|equal)Button\z");
    }
    static string EditorText(AutomationElement e,out bool writable) {
        object pattern;
        writable=false;
        if(e.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)) {
            var v=((ValuePattern)pattern).Current;
            writable=!v.IsReadOnly;
            return v.Value;
        }
        if(!e.TryGetCurrentPattern(TextPattern.Pattern,out pattern)) return null;
        var range=((TextPattern)pattern).DocumentRange;
        writable=false.Equals(range.GetAttributeValue(TextPattern.IsReadOnlyAttribute));
        string text=range.GetText(65537);
        // RichEdit may include one synthetic final paragraph mark.
        return text.EndsWith("\r",StringComparison.Ordinal)?text.Substring(0,text.Length-1):text;
    }
    static bool Scrollable(AutomationElement e) {
        object pattern;
        if(e.TryGetCurrentPattern(ScrollPattern.Pattern,out pattern) && ((ScrollPattern)pattern).Current.VerticallyScrollable) return true;
        var h=new IntPtr(e.Current.NativeWindowHandle);
        var s=new ScrollInfo {size=Marshal.SizeOf(typeof(ScrollInfo)),mask=3};
        return h!=IntPtr.Zero && GetScrollInfo(h,1,ref s) && s.max>s.min && (long)s.max-s.min+1>s.page;
    }
    static bool Editor(App app,ControlType type) {
#if !HANDSFREE_RELEASE
        if(app==App.Fixture) return type==ControlType.Edit || type==ControlType.Document;
#endif
        return app==App.Notepad && type==ControlType.Document;
    }
    static bool OwnedEditor(IntPtr root,IntPtr child,int pid,AutomationElement e) {
        int owner;
        return child!=IntPtr.Zero && child!=root && GetAncestor(child,2)==root &&
            GetWindowThreadProcessId(child,out owner)!=0 && owner==pid && e.Current.ProcessId==pid &&
            Automation.Compare(e,AutomationElement.FromHandle(child)) && !e.Current.IsPassword;
    }
    static int? Caret(IntPtr root,int pid,App app,AutomationElement e,string value) {
#if !HANDSFREE_RELEASE
        var c=e.Current;
        var child=new IntPtr(c.NativeWindowHandle);
        if(app==App.Fixture && c.ControlType==ControlType.Edit && OwnedEditor(root,child,pid,e)) {
            var cls=new StringBuilder(256);
            IntPtr packed;
            // EM_GETSEL, no cross-process pointers. SMTO_BLOCK | ABORTIFHUNG | ERRORONEXIT.
            if(GetClassName(child,cls,cls.Capacity)>0 && cls.ToString().StartsWith("WindowsForms10.EDIT.",StringComparison.OrdinalIgnoreCase) &&
               SendMessageTimeout(child,0xB0,IntPtr.Zero,IntPtr.Zero,0x23,150,out packed)!=IntPtr.Zero &&
               OwnedEditor(root,child,pid,e)) {
                int pair=unchecked((int)packed.ToInt64());
                if(pair!=-1) {
                    int start=pair&65535, end=(pair>>16)&65535;
                    if(start!=end || end>value.Length) return null;
                    return start;
                }
            }
        }
#endif
        object pattern;
        if(!e.TryGetCurrentPattern(TextPattern.Pattern,out pattern)) return null;
        var text=(TextPattern)pattern;
        var selection=text.GetSelection();
        if(selection==null || selection.Length!=1) return null;
        var point=selection[0];
        if(point.CompareEndpoints(TextPatternRangeEndpoint.Start,point,TextPatternRangeEndpoint.End)!=0) return null;
        var prefix=text.DocumentRange.Clone();
        prefix.MoveEndpointByRange(TextPatternRangeEndpoint.End,point,TextPatternRangeEndpoint.Start);
        string before=prefix.GetText(65537);
        if(before==null || !value.StartsWith(before,StringComparison.Ordinal) ||
           (before.Length==0 && prefix.CompareEndpoints(TextPatternRangeEndpoint.Start,prefix,TextPatternRangeEndpoint.End)!=0)) return null;
        return before.Length; // UTF-16 code units, not UIA TextUnit.Character.
    }
    static double? ScrollY(IntPtr root,int pid,AutomationElement e) {
        var child=new IntPtr(e.Current.NativeWindowHandle);
        var s=new ScrollInfo {size=Marshal.SizeOf(typeof(ScrollInfo)),mask=7};
        if(OwnedEditor(root,child,pid,e) && GetScrollInfo(child,1,ref s) && s.page>=0 &&
           s.max>s.min && (long)s.max-s.min+1>s.page && s.pos>=s.min && s.pos<=s.max-Math.Max(0,s.page-1L)) return s.pos;
        object pattern;
        if(e.TryGetCurrentPattern(ScrollPattern.Pattern,out pattern)) {
            var scroll=((ScrollPattern)pattern).Current;
            double y=scroll.VerticalScrollPercent;
            if(scroll.VerticallyScrollable && y>=0 && y<=100) return y;
        }
        return null;
    }
    static void EditorState(Json node,IntPtr root,int pid,App app,AutomationElement e,string value) {
        node["empty"]=value.Length==0;
        if((bool)node["focused"]) {
            try {
                var caret=Caret(root,pid,app,e,value);
                if(caret.HasValue && e.Current.HasKeyboardFocus) node["caret"]=caret.Value;
            } catch(InvalidOperationException) {} catch(NotSupportedException) {} catch(COMException) {}
        }
        try {
            var y=ScrollY(root,pid,e);
            if(y.HasValue) node["scrollY"]=y.Value;
        } catch(InvalidOperationException) {} catch(NotSupportedException) {} catch(COMException) {}
    }
    static List<string> Actions(App app,AutomationElement e,string value,bool writable,bool plan) {
        var a=new List<string>();
        if(app==App.Denied || !Usable(e)) return a;
        var c=e.Current;
        bool edit=plan?Editor(app,c.ControlType):(c.ControlType==ControlType.Edit || c.ControlType==ControlType.Document);
        if(app!=App.Calculator && (edit || c.ControlType==ControlType.ListItem)) {
            a.Add("click"); a.Add("double_click");
            if(edit && c.HasKeyboardFocus) {
                a.Add("keypress");
                if(value=="" && writable) a.Add("type");
                if(Scrollable(e)) a.Add("scroll");
            }
        }
        object pattern;
        if(ButtonAllowed(app,e) && e.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)) a.Add("invoke");
        return a;
    }
    // Length-prefixed fields; exclude focus, selection, caret and the derived actions.
    static string Describe(IntPtr h,Json target,Tree tree,App app,Json plan=null) {
        int pid=(int)target[target.ContainsKey("calculatorPid")?"calculatorPid":"pid"];
        var identities=new HashSet<string>();
        Bounds b;
        if(!GetWindowRect(h,out b)) throw new InvalidOperationException();
        using(var stream=new MemoryStream())
        using(var w=new BinaryWriter(stream,Encoding.UTF8))
        using(var sha=SHA256.Create()) {
            w.Write(h.ToInt64()); w.Write((int)target["pid"]); w.Write((string)target["start"]); w.Write((string)target["title"]);
            w.Write(b.left); w.Write(b.top); w.Write(b.right); w.Write(b.bottom);
            for(int i=0;i<tree.Nodes.Count;i++) {
                controlStage="BOUNDS";
                var e=tree.Nodes[i]; var node=tree.Elements[i]; var c=e.Current;
                var r=c.BoundingRectangle;
                w.Write((string)node["id"]); w.Write(i==0?"":(string)node["parent"]);
                controlStage="IDENTITY";
                var runtime=e.GetRuntimeId();
                if(plan!=null) Guard(runtime!=null && runtime.Length>0 && !c.IsPassword,"UNSAFE_TREE");
                w.Write(runtime.Length);
                foreach(int part in runtime) w.Write(part);
                var type=c.ControlType;
                string automationId=c.AutomationId;
                w.Write(type.Id); w.Write(automationId); w.Write(c.NativeWindowHandle);
                w.Write(r.X); w.Write(r.Y); w.Write(r.Width); w.Write(r.Height);
                w.Write(c.IsEnabled); w.Write(c.IsOffscreen);
                node["actions"]=new List<string>();
                if((string)node["name"]=="[REDACTED]" || c.IsPassword) {
                    Guard(plan==null,"UNSAFE_TREE"); w.Write(false); continue;
                }
                string name=c.Name;
                w.Write(true); w.Write(name);
                if(plan!=null && app==App.Calculator && c.ProcessId==pid &&
                   (automationId=="CalculatorResults" || automationId=="CalculatorExpression")) {
                    bool display=automationId=="CalculatorResults";
                    string field=display?"calculatorDisplay":"calculatorExpression";
                    Guard(!plan.ContainsKey(field) && type!=ControlType.Edit && (!display || Usable(e)),"CALCULATOR_ELEMENT_INVALID");
                    plan[field]=display?ParseDisplay(name):name;
                }
                bool writable=false;
                string value=null;
                if(c.ControlType==ControlType.Edit || c.ControlType==ControlType.Document) {
                    if(!tree.Safe && TreeWalker.RawViewWalker.GetFirstChild(e)!=null) { w.Write(false); continue; }
                    w.Write(true);
                    controlStage="EDITOR_TEXT";
                    value=EditorText(e,out writable);
                    if(value==null || value.Length>65536) tree.Complete=false;
                    object pattern;
                    if(c.ControlType==ControlType.Document && e.TryGetCurrentPattern(TextPattern.Pattern,out pattern)) {
                        controlStage="VISIBLE_RANGES";
                        try {
                            var ranges=((TextPattern)pattern).GetVisibleRanges();
                            w.Write(ranges.Length);
                            foreach(var range in ranges) w.Write(range.GetText(65536));
                        } catch(InvalidOperationException) {
                            // Some WinForms providers expose TextPattern but no visible ranges.
                            // Bind the full value above and the native scroll position instead.
                            var scroll=new ScrollInfo {size=Marshal.SizeOf(typeof(ScrollInfo)),mask=4};
                            w.Write(-2);
                            w.Write(GetScrollInfo(new IntPtr(c.NativeWindowHandle),1,ref scroll)?scroll.pos:-1);
                        }
                    } else w.Write(-1);
                }
                w.Write(value??""); w.Write(writable);
                controlStage="ACTIONS";
                var actions=Actions(app,e,value,writable,plan!=null);
                node["actions"]=actions;
                if(plan!=null && actions.Count>0) {
                    string identity=String.Join(":",Array.ConvertAll(runtime,x=>x.ToString(CultureInfo.InvariantCulture)));
                    Guard(c.ProcessId==pid && identities.Add(identity),"INVALID_IDENTITY");
                    node["focused"]=c.HasKeyboardFocus;
                    node["automationId"]=automationId;
                    node["identity"]=identity;
                    if(Editor(app,type) && value!=null) {
                        EditorState(node,h,pid,app,e,value);
                        // Resume binds the document, not transient status-bar labels.
                        // The full tree stamp above is still required for every action.
                        using(var data=new MemoryStream())
                        using(var doc=new BinaryWriter(data,Encoding.UTF8))
                        using(var digest=SHA256.Create()) {
                            doc.Write(h.ToInt64()); doc.Write(pid); doc.Write((string)target["start"]);
                            doc.Write((string)target["title"]); doc.Write(identity); doc.Write(type.Id);
                            doc.Write(automationId); doc.Write(c.NativeWindowHandle); doc.Write(writable);
                            doc.Write(value); doc.Flush();
                            node["documentStamp"]=Convert.ToBase64String(digest.ComputeHash(data.ToArray()));
                        }
                    }
                    Guard(!c.IsPassword && c.ControlType==type && c.AutomationId==automationId &&
                        c.HasKeyboardFocus==(bool)node["focused"] && Automation.Compare(runtime,e.GetRuntimeId()),"UNSAFE_TREE");
                }
            }
            if(plan!=null) {
                Guard(tree.Safe && tree.Complete && IsWindowEnabled(h),"UNSAFE_TREE");
                if(app==App.Calculator) Guard(plan.ContainsKey("calculatorDisplay") && plan.ContainsKey("calculatorExpression"),"CALCULATOR_ELEMENT_MISSING");
            }
            if(!tree.Complete || !IsWindowEnabled(h)) {
                tree.Complete=false;
                foreach(var node in tree.Elements) node["actions"]=new List<string>();
            }
            w.Flush();
            return Convert.ToBase64String(sha.ComputeHash(stream.GetBuffer(),0,(int)stream.Length));
        }
    }

    static readonly string[] Navigation={"PageUp","PageDown","End","Home","Left","Up","Right","Down"};
    static void Ready(IntPtr h) {
        foreach(int k in new[]{1,2,4,5,6,16,17,18,27,91,92}) Guard(GetAsyncKeyState(k)>=0,"USER_INPUT");
        Guard(IsWindowEnabled(h) && GetForegroundWindow()==h,"LOST_FOCUS");
    }
    static void Focused(IntPtr h,AutomationElement e) {
        var current=AutomationElement.FocusedElement;
        Guard(current!=null && Automation.Compare(current,e) && e.Current.HasKeyboardFocus && Usable(e),"FOCUS_MISMATCH");
        Ready(h);
    }
    static bool sendAttempted;
    static void Send(Event[] events) {
        sendAttempted=true; // Never classify a partial or failed SendInput as safe to repeat.
        controlStage="INPUT_INCOMPLETE_DO_NOT_RETRY";
        Guard(SendInput((uint)events.Length,events,Marshal.SizeOf(typeof(Event)))==events.Length,controlStage);
    }
    static void Hit(IntPtr h,AutomationElement e,Point p) {
        var point=new System.Windows.Point(p.X,p.Y);
        var hit=AutomationElement.FromPoint(point);
        Guard(hit!=null && Automation.Compare(hit,e) && Usable(e) && e.Current.BoundingRectangle.Contains(point) &&
              GetAncestor(WindowFromPoint(p),2)==h,"HIT_MISMATCH");
        Ready(h);
    }
    static void Mouse(IntPtr h,Json target,AutomationElement e,string op,int amount) {
        var r=e.Current.BoundingRectangle;
        var p=new Point(checked((int)(r.Left+r.Width/2)),checked((int)(r.Top+r.Height/2)));
        bool wheel=op=="scroll";
        var before=AutomationElement.FocusedElement;
        Guard(before!=null && before.Current.ProcessId==(int)target["pid"],"FOCUS_MISMATCH");
        var down=new Event {mouseFlags=2}; var up=new Event {mouseFlags=4};
        var events=wheel?new[]{new Event {mouseFlags=0x800,delta=120*amount}}:
            op=="click"?new[]{down,up}:new[]{down,up,down,up};
        if(wheel) Focused(h,e);
        Hit(h,e,p);
        Guard(SetCursorPos(p.X,p.Y),"MOVE_FAILED");
        Verify(h,target);
        var after=AutomationElement.FocusedElement;
        Guard(after!=null && Automation.Compare(before,after),"FOCUS_MISMATCH");
        if(wheel) { Guard(Scrollable(e),"NOT_SCROLLABLE"); Focused(h,e); }
        Hit(h,e,p);
        Point actual;
        Guard(GetCursorPos(out actual) && actual==p,"CURSOR_CHANGED");
        Send(events);
    }
    static void Keyboard(IntPtr h,Json target,AutomationElement e,string text,int vk) {
        bool typing=text!=null;
        var events=new Event[typing?2*text.Length:2];
        for(int i=0;i<events.Length;i++) events[i]=new Event {kind=1,vk=(ushort)vk,
            scan=typing?text[i/2]:(ushort)0,keyFlags=(uint)((typing?4:1)+2*(i%2))};
        Focused(h,e);
        bool writable;
        if(typing) Guard(EditorText(e,out writable)=="" && writable,"NOT_EMPTY_OR_READONLY");
        Verify(h,target);
        Focused(h,e);
        Send(events);
        if(!typing) return;
        // A successful edit can change the window title. Never resend on uncertain readback.
        controlStage="READBACK_FAILED_DO_NOT_RETRY";
        for(int i=0;i<30;i++) {
            Thread.Sleep(50);
            Focused(h,e);
            if(EditorText(e,out writable)==text) { Focused(h,e); return; }
        }
        throw new InvalidOperationException();
    }
    static AutomationElement CalcElement(AutomationElement root,int pid,string id) {
        var e=root.FindFirst(TreeScope.Descendants,new AndCondition(
            new PropertyCondition(AutomationElement.ProcessIdProperty,pid),
            new PropertyCondition(AutomationElement.AutomationIdProperty,id)));
        Guard(e!=null && (id=="CalculatorExpression" || Usable(e)),"CALCULATOR_ELEMENT_MISSING");
        return e;
    }
    static string ParseDisplay(string name) {
        const string error="CALCULATOR_DISPLAY_INVALID";
        Guard(!String.IsNullOrEmpty(name) && name.Length<=256,error);
        string value=Regex.Replace(name.Trim(),@"\A(?:Display is\b|\u663e\u793a\u4e3a|\u986f\u793a\u70ba)[ \t\u00a0]*[:\uff1a]?[ \t\u00a0]*","",
            RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
        var format=CultureInfo.CurrentCulture.NumberFormat;
        string dec=format.NumberDecimalSeparator, group=format.NumberGroupSeparator;
        Guard((dec=="." || dec==",") && dec!=group,error);
        string integer="[0-9]+";
        int[] sizes=format.NumberGroupSizes;
        bool grouped=sizes.Length==1 && sizes[0]==3 && (group=="," || group=="." || group==" " || group=="\u00a0" || group=="\u202f");
        if(grouped)
            integer="(?:[0-9]+|[1-9][0-9]{0,2}(?:"+Regex.Escape(group)+"[0-9]{3})+)";
        var match=Regex.Match(value,@"\A([+\-\u2212]?)("+integer+")(?:"+Regex.Escape(dec)+@"([0-9]+))?\z");
        Guard(match.Success,error);
        string whole=match.Groups[2].Value;
        if(grouped) whole=whole.Replace(group,"");
        return match.Groups[1].Value.Replace('\u2212','-')+whole+(match.Groups[3].Success?"."+match.Groups[3].Value:"");
    }
    static string Display(AutomationElement root,int pid){
        return ParseDisplay(CalcElement(root,pid,"CalculatorResults").Current.Name);
    }
    // Only two positive integer operands. Never send keys or move the pointer.
    static Json Calculate(Json request){
        var target=(Json)request["target"];
        var h=new IntPtr(long.Parse((string)target["hwnd"]));
        string keys=(string)request["expression"];
        Guard(Regex.IsMatch(keys,@"\A[1-9][0-9]{0,4}\+[1-9][0-9]{0,4}=\z"),"INVALID_EXPRESSION");
        Verify(h,target);
        Guard(TargetApp(h,target)==App.Calculator,"APP_DENIED");
        int pid=(int)target[target.ContainsKey("calculatorPid")?"calculatorPid":"pid"];
        var root=AutomationElement.FromHandle(h);
        var expr=CalcElement(root,pid,"CalculatorExpression");
        Guard(Display(root,pid)=="0" && !Regex.IsMatch(expr.Current.Name,@"[0-9]"),"RESET_REQUIRED");
        var trace=new List<string>();
        int left=0,number=0;
        foreach(char key in keys){
            Verify(h,target);
            Guard(IsWindowEnabled(h) && TargetApp(h,target)==App.Calculator,"STALE_TARGET");
            string id=key=='+'?"plusButton":key=='='?"equalButton":"num"+key+"Button";
            var button=CalcElement(root,pid,id);
            Guard(ButtonAllowed(App.Calculator,button),"ACTION_DENIED");
            var invoke=(InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern);
            string prev=expr.Current.Name;
            Guard(Display(root,pid)==(trace.Count==0?"0":trace[trace.Count-1]),"DISPLAY_CHANGED");
            Verify(h,target);
            controlStage="INVOKE_UNCONFIRMED";
            invoke.Invoke();
            if(key=='+'){left=number;number=0;}
            else if(key=='=')number+=left;
            else number=number*10+(key-'0');
            var expected=(key=='+'?left:number).ToString(System.Globalization.CultureInfo.InvariantCulture);
            bool verified=false;
            for(int i=0;i<24;i++) {
                Thread.Sleep(45);
                var actual=Display(root,pid);
                if(actual==expected && ((key!='+'&&key!='=') || expr.Current.Name!=prev)){
                    trace.Add(actual);verified=true;break;
                }
            }
            Guard(verified,"STEP_READBACK_FAILED");
        }
        Verify(h,target);
        var output=new Json{{"steps",trace},{"display",trace[trace.Count-1]},{"expression",expr.Current.Name}};
        if(true.Equals(request["image"])){
            Thread.Sleep(150);int width,height;
            var pixels=Host.Capture(h,out width,out height);
            Verify(h,target);
            Guard(Display(root,pid)==trace[trace.Count-1],"DISPLAY_CHANGED");
            AddImage(output,pixels,width,height);
        }
        return output;
    }
    static Json Control(Json request) {
        sendAttempted=false;
        try { return ExecuteControl(request); }
        catch(InvalidOperationException) {
            if(!sendAttempted && (string)request["op"]=="keypress" && request.ContainsKey("expectedCaret") &&
               (controlStage=="USER_INPUT" || controlStage=="LOST_FOCUS" || controlStage=="FOCUS_MISMATCH"))
                return new Json{{"ok",false},{"dispatch","not_sent"},{"reason",controlStage}};
            throw;
        }
    }
    static Json ExecuteControl(Json request) {
        if((string)request["op"]=="calculate")return Calculate(request);
        var target=(Json)request["target"];
        var op=(string)request["op"];
        var stamp=(string)request["stamp"];
        Guard(IntPtr.Size==8 && (target.Count==5 || (target.Count==7 && target.ContainsKey("calculatorPid") && target.ContainsKey("calculatorStart"))) && !String.IsNullOrEmpty(stamp),"INVALID_REQUEST");
        var fields=new List<string>{"target","stamp","op"};
        bool guardedInvoke=request.ContainsKey("inputEpoch");
        if(guardedInvoke)fields.Add("inputEpoch");
        string id=null,text=null;
        int amount=0,vk=0;
        if(op!="focus") { fields.Add("elementId"); id=(string)request["elementId"]; Guard(id!=null,"INVALID_ELEMENT"); }
        switch(op) {
            case "focus": case "click": case "double_click": case "invoke": break;
            case "scroll": fields.Add("amount"); amount=(int)request["amount"];
                Guard(amount>=-3 && amount<=3 && amount!=0,"INVALID_AMOUNT"); break;
            case "keypress": fields.Add("key"); fields.Add("expectedCaret"); vk=33+Array.IndexOf(Navigation,(string)request["key"]);
                Guard(vk>=33,"INVALID_KEY"); break;
            case "type": fields.Add("text"); text=(string)request["text"];
                // Approval is bound to this exact string by the caller. No clipboard or submit keys.
                Guard(text!=null && Regex.IsMatch(text,@"\A[\u3400-\u4DBF\u4E00-\u9FFF\u3001\u3002\uFF0C\uFF01\uFF1F\uFF1A\uFF1B ]{1,1024}\z") &&
                    Regex.IsMatch(text,@"[\u3400-\u4DBF\u4E00-\u9FFF]"),"INVALID_TEXT"); break;
            default: throw new InvalidDataException();
        }
        bool awaitForeground=op=="focus" && request.ContainsKey("awaitForeground") && true.Equals(request["awaitForeground"]);
        if(awaitForeground) fields.Add("awaitForeground");
        foreach(string field in request.Keys) Guard(fields.Contains(field),"INVALID_REQUEST");
        controlStage="STALE_TARGET";
        var h=new IntPtr(long.Parse((string)target["hwnd"]));
        Verify(h,target);
        int pid=(int)target["pid"];
        var app=TargetApp(h,target);
        Guard(app!=App.Denied,"APP_DENIED");
        if(guardedInvoke){
            Guard(op=="invoke" && app==App.Calculator && request["inputEpoch"] is string,"INVALID_REQUEST");
            CheckEpoch((string)request["inputEpoch"],ViewInput(h));
        }
        bool background=!guardedInvoke && op=="invoke" && app==App.Calculator;
        if(op!="focus"&&!background) Ready(h);
        controlStage="STALE_STAMP";
        var tree=new Tree(h,pid,target);
        Guard(Describe(h,target,tree,app)==stamp && tree.Complete,"STALE_STAMP");
        Verify(h,target);
        var ok=new Json{{"ok",true}};
        if(op=="focus") {
            if(awaitForeground) {
                // One normal activation request. The user can bring the approved
                // window forward manually; polling never sends input or reactivates.
                if(GetForegroundWindow()!=h) SetForegroundWindow(h);
                var timer=System.Diagnostics.Stopwatch.StartNew();
                int stable=0;
                while(timer.ElapsedMilliseconds<12000) {
                    controlStage="STALE_TARGET";
                    Verify(h,target);
                    Guard(TargetApp(h,target)==app && IsWindowEnabled(h),"STALE_TARGET");
                    bool ready=GetForegroundWindow()==h;
                    foreach(int k in new[]{1,2,4,5,6,16,17,18,27,91,92}) if(GetAsyncKeyState(k)<0) ready=false;
                    stable=ready?stable+1:0;
                    if(stable>=3) { Ready(h); return ok; }
                    Thread.Sleep(125);
                }
                Guard(false,"FOCUS_TIMEOUT");
                return ok;
            }
            Guard(GetForegroundWindow()==h || SetForegroundWindow(h),"FOCUS_FAILED");
            Guard(GetForegroundWindow()==h,"FOCUS_FAILED");
            return ok;
        }
        int index=tree.Elements.FindIndex(node=>(string)node["id"]==id);
        Guard(index>=0,"INVALID_ELEMENT");
        var e=tree.Nodes[index];
        Guard(((List<string>)tree.Elements[index]["actions"]).Contains(op) && Usable(e),"ACTION_DENIED");
        controlStage="CONTROL_FAILED";
        if(!background)Ready(h);
        if(op=="invoke") {
            if(target.ContainsKey("calculatorPid"))Guard(e.Current.ProcessId==(int)target["calculatorPid"],"ACTION_DENIED");
            var invoke=(InvokePattern)e.GetCurrentPattern(InvokePattern.Pattern);
            Guard(ButtonAllowed(app,e) && Usable(e),"ACTION_DENIED");
            Verify(h,target); if(!background)Ready(h);
            if(guardedInvoke)CheckEpoch((string)request["inputEpoch"],ViewInput(h));
            invoke.Invoke();
            if(guardedInvoke)CheckEpoch((string)request["inputEpoch"],ViewInput(h));
        } else if(op=="type" || op=="keypress") {
            if(op=="keypress" && request.ContainsKey("expectedCaret")) {
                bool writable;
                Focused(h,e);
                Guard(Caret(h,pid,app,e,EditorText(e,out writable))==(int)request["expectedCaret"],"POSITION_CHANGED");
            }
            Keyboard(h,target,e,text,vk);
        }
        else Mouse(h,target,e,op,amount);
        return ok;
    }
}
