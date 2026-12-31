using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using Json=System.Collections.Generic.Dictionary<string,object>;

static partial class ReadOnly {
    enum ViewApp { None, Paint, Note }
    static ViewApp ViewTrust(string path,string family,string cls) {
        var file=Path.GetFileName(path).ToLowerInvariant();
        bool system=String.Equals(path,Path.Combine(Environment.SystemDirectory,file),StringComparison.OrdinalIgnoreCase);
        if(file=="mspaint.exe" && (system || family=="Microsoft.Paint_8wekyb3d8bbwe") &&
            (cls=="MSPaintApp" || cls=="WinUIDesktopWin32WindowClass" || cls=="Microsoft.UI.Xaml.Window")) return ViewApp.Paint;
        if(file=="notepad.exe" && (system || family=="Microsoft.WindowsNotepad_8wekyb3d8bbwe") && cls=="Notepad") return ViewApp.Note;
        return ViewApp.None;
    }
    static ViewApp TrustedView(IntPtr h,Json target) {
        string ignored;
        return TrustedView(h,target,out ignored);
    }
    static string CaptionGate(string title) {
        title=title.Trim(' ','\u200e','\u200f','\u00a0');
        if(title=="记事本" || title=="Notepad")return "VIEW_TITLE_APP";
        if(Regex.IsMatch(title,@"\A(?:无标题|Untitled)[ \u00a0\u200e\u200f]*[-–—][ \u00a0\u200e\u200f]*(?:记事本|Notepad)\z"))return null;
        if(title=="Untitled - Notepad" || title=="无标题 - 记事本") return null;
        if(title=="无标题" || title=="Untitled") return "VIEW_TITLE_SHORT";
        if(title=="无标题 - Windows 记事本" || title=="Untitled - Windows Notepad") return "VIEW_TITLE_WINDOWS";
        return "VIEW_TITLE_OTHER";
    }
    static ViewApp TrustedView(IntPtr h,Json target,out string reason) {
        reason="VIEW_APP";
        string app=((string)target["app"]).ToLowerInvariant();
        if(target.Count!=5 || (app!="mspaint" && app!="notepad")) return ViewApp.None;
        reason="VIEW_DISABLED"; if(!IsWindowEnabled(h))return ViewApp.None;
        reason="VIEW_OWNER"; if(GetAncestor(h,3)!=h)return ViewApp.None;
        reason="VIEW_PROCESS";
        var p=OpenProcess(0x1000,false,(int)target["pid"]);
        if(p==IntPtr.Zero) return ViewApp.None;
        try {
            int n=32768;
            var path=new StringBuilder(n); var cls=new StringBuilder(256); var family=new StringBuilder(256);
            long start,exit,kernel,user;
            reason="VIEW_START";
            if(!GetProcessTimes(p,out start,out exit,out kernel,out user) || start.ToString(CultureInfo.InvariantCulture)!=(string)target["start"]) return ViewApp.None;
            reason="VIEW_PATH";if(!QueryFullProcessImageName(p,0,path,ref n))return ViewApp.None;
            reason="VIEW_CLASS";if(GetClassName(h,cls,256)==0 || (app=="notepad" && cls.ToString()!="Notepad"))return ViewApp.None;
            n=256;
            var status=GetPackageFamilyName(p,ref n,family);
            var trusted=ViewTrust(path.ToString(),status==0?family.ToString():"",cls.ToString());
            reason=status==0?"VIEW_PACKAGE":"VIEW_PACKAGE_QUERY";
            if(trusted==ViewApp.None)return trusted;
            if(trusted==ViewApp.Note && (reason=CaptionGate((string)target["title"]))=="VIEW_TITLE_OTHER")return ViewApp.None;
            reason="VIEW_CONTEXT";return trusted;
        } finally { CloseHandle(p); }
    }

    static readonly string[] percentages={"50","75","100","125","150","200"};
    static readonly Regex riskyView=new Regex(@"文件|保存|共享|分享|提交|发送|上传|导出|打印|删除|打开|账户|帐户|file|save|share|submit|send|upload|export|print|delete|open|account|dialog|popup|https?://",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    static string ViewKind(ViewApp app,string role,string name,string aid,bool toolbar) {
        if(name.Length==0 || RiskyViewName(app,name) || riskyView.IsMatch(aid) || deniedWindow.IsMatch(aid)) return null;
        if(app==ViewApp.Paint && role=="Slider" && !Regex.IsMatch(aid,@"opacity|brush|size|width|height|透明度|大小",RegexOptions.IgnoreCase) &&
            Regex.IsMatch(name,@"\A(?:Zoom(?: level| slider)?|缩放(?:级别|滑块)?|缩放比例)\z",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant)) return "zoom";
        if(!toolbar || (role!="RadioButton" && role!="Button" && role!="CheckBox" && role!="ListItem")) return null;
        if(app==ViewApp.Paint) {
            if(Regex.IsMatch(name,@"\A(?:Pencil|Eraser|Color picker|Magnifier|Brush|Fill with color|铅笔|橡皮擦|取色器|放大镜|画笔|用颜色填充)\z")) return "tool";
            if(Regex.IsMatch(name,@"\A(?:Black|White|Red|Blue|Green|Yellow|Orange|Purple|Gray|黑色|白色|红色|蓝色|绿色|黄色|橙色|紫色|灰色)\z")) return "color";
        }
        if(app==ViewApp.Note && (role=="Button" || role=="CheckBox") && Regex.IsMatch(name,@"\A(?:(?:Bold|加粗|粗体)(?: ?\(Ctrl\+B\))?|(?:Italic|斜体)(?: ?\(Ctrl\+I\))?|(?:Strikethrough|删除线)(?: ?\(Ctrl\+Shift\+X\))?)\z")) return "format";
        return null;
    }

    static bool RiskyViewName(ViewApp app,string name) {
        return riskyView.IsMatch(name) && !(app==ViewApp.Note && Regex.IsMatch(name,@"\A删除线(?: ?\(Ctrl\+Shift\+X\))?\z"));
    }
    sealed class ViewBinding {
        internal string Kind,Name,Aid,Role,State,Parent,Mode;
        internal AutomationElement Node;
        internal Action<double> Dispatch;
        internal bool Public;
        internal double Min,Max,Step,Current;
        internal readonly Dictionary<string,double> Goals=new Dictionary<string,double>();
        internal bool Zoom(double min,double max,double step,double current,bool readOnly) {
            if(readOnly || !(min>=-100 && max<=100000 && min<max && current>=min && current<=max)) return false;
            Min=min; Max=max; Current=current; State=current.ToString("R",CultureInfo.InvariantCulture);
            // Indexed/logarithmic sliders are not percentages. Move one bounded native step only.
            if((min==1 || min==5 || min==10 || min==12.5 || min==25) &&
                (max==800 || max==1000 || max==1600 || max==3200 || max==6400) && current>0) {
                Mode="percent";
                foreach(string v in percentages) {
                    int n=int.Parse(v,CultureInfo.InvariantCulture);
                    if(n!=current) Goals.Add(v,n);
                }
            } else {
                Mode="relative";
                if(!(step>0 && step<=Math.Min(10,(max-min)/4))) return false;
                Step=step;
                if(current+step<=max && current+step>current) Goals.Add("up",current+step);
                if(current-step>=min && current-step<current) Goals.Add("down",current-step);
            }
            return Goals.Count!=0;
        }
        internal void Switch(bool on,bool selection) {
            Mode=selection?"select":"toggle"; State=on?"on":"off";
            if(!on) Goals.Add("on",1);
            else if(!selection && Kind=="format") Goals.Add("off",0);
        }
        internal bool Same(ViewBinding other) {
            return other!=null && other.Public && Object.Equals(Node,other.Node) && Kind==other.Kind && Name==other.Name &&
                Aid==other.Aid && Role==other.Role && Parent==other.Parent && Mode==other.Mode && Min==other.Min && Max==other.Max && Step==other.Step;
        }
        internal bool Reached(ViewBinding result,string value) {
            if(!Same(result)) return false;
            if(Kind!="zoom") return result.State==value;
            double expected=Goals[value];
            return Mode=="percent" ? result.Current==expected :
                (value=="up" ? result.Current>Current : result.Current<Current) && Math.Abs(result.Current-expected)<=Step*0.000001;
        }
        internal void Describe(Json item) {
            if(!Name.Equals(item["name"]) || !Role.Equals(item["role"]) || !true.Equals(item["enabled"])) return;
            Public=true;
            item["state"]=State;
            item["options"]=new List<string>(Goals.Keys).ToArray();
            if(Goals.Count!=0) item["capabilities"]=new[]{"inspect","view"};
        }
    }

    sealed class ViewMap {
        internal ViewApp App;
        internal string FormatStatus,StatusIdentity;
        internal List<TaskNode> PaintNodes;
        internal bool VerifiedBlank;
        internal AutomationElement Document;
        readonly Dictionary<string,string> identities=new Dictionary<string,string>{{"",""}}, parentIds=new Dictionary<string,string>();
        readonly HashSet<string> blocked=new HashSet<string>(), bars=new HashSet<string>(), seen=new HashSet<string>(), duplicates=new HashSet<string>();
        readonly Dictionary<string,ViewBinding> fields=new Dictionary<string,ViewBinding>();
        bool note,requireTab;
        int tabs,untitled;
        internal static bool UntitledTab(string name){return name=="无标题. 未修改。" || name=="Untitled. Not modified.";}
        string reason="VIEW_CONTEXT";
        readonly Dictionary<string,string> issues=new Dictionary<string,string>();
        readonly HashSet<string> formatGroups=new HashSet<string>();
        readonly HashSet<string> headingGroups=new HashSet<string>();
        internal void Begin(IntPtr h,Json target) {
            note=String.Equals((string)target["app"],"notepad",StringComparison.OrdinalIgnoreCase);
            App=TrustedView(h,target,out reason);
            requireTab=note && CaptionGate((string)target["title"])!=null;
        }
        internal void Observe(AutomationElement e,string role,string name,string aid,string raw,string parent,string identity,bool hidden,bool enabled) {
            if(App==ViewApp.None) return;
            if(requireTab && role=="TabItem") {tabs++;if(!hidden && enabled && UntitledTab(name))untitled++;}
            identities.Add(raw,identity);
            parentIds.Add(raw,identities[parent]);
            if(parent!="" && !hidden && (role=="Window" || role=="Menu" || role=="MenuBar" && e.Current.HasKeyboardFocus ||
                (role=="Edit" && e.Current.HasKeyboardFocus) ||
                Regex.IsMatch(aid,@"ContentDialog|FilePicker|SaveAsDialog|ShareDialog",RegexOptions.IgnoreCase))) { App=ViewApp.None; return; }
            if(App==ViewApp.Note && role=="Document") {
                if(Document!=null || hidden || !enabled) { reason="VIEW_DOCUMENT"; App=ViewApp.None; return; }
                Document=e;
            }
            if(blocked.Contains(parent) || hidden || !enabled || role=="Document" || role=="Edit" || role=="MenuItem" || role=="MenuBar" || role=="TitleBar" ||
                (parent!="" && (RiskyViewName(App,name) || riskyView.IsMatch(aid)))) blocked.Add(raw);
            if(bars.Contains(parent) || role=="ToolBar" || ((role=="Group" || role=="Pane" || role=="List") &&
                Regex.IsMatch(name,@"\A(?:Tools|Colors|Formatting|工具|颜色|格式)\z"))) bars.Add(raw);
            // Some WinUI command bars expose a Pane instead of ToolBar. Require both
            // heading and list siblings, then still require a real TogglePattern.
            if(App==ViewApp.Note && parent!="" && !blocked.Contains(raw) && role=="Button") {
                if(name=="标题" || name=="Heading") headingGroups.Add(parent);
                if((name=="列表" || name=="List") && headingGroups.Contains(parent)) formatGroups.Add(parent);
                if(formatGroups.Contains(parent)) bars.Add(raw);
            }
            string kind=ViewKind(App,role,name,aid,bars.Contains(raw));
            if(kind!=null && !seen.Add(Key(kind,name))) duplicates.Add(Key(kind,name));
        }
        static string Key(string kind,string name) { return kind=="zoom"?kind:kind+":"+name; }
        internal void Bind(AutomationElement e,string raw,string id,string role,string name,string aid,string toggle,string selected,string range) {
            if(App==ViewApp.None) return;
            if(note) issues[id]="VIEW_BLOCKED_PARENT";
            if(blocked.Contains(raw)) return;
            if(note) issues[id]=bars.Contains(raw)?"VIEW_POLICY":"VIEW_TOOLBAR";
            var kind=ViewKind(App,role,name,aid,bars.Contains(raw));
            if(kind==null) return;
            var b=new ViewBinding{Node=e,Kind=kind,Name=name,Aid=aid,Role=role};
            object pattern;
            try {
                if(note) issues[id]="VIEW_PARENT";
                var parent=TreeWalker.RawViewWalker.GetParent(e);
                if(parent==null || parent.Current.ProcessId!=e.Current.ProcessId) return;
                b.Parent=ViewIdentity(parent);
                if(b.Parent!=parentIds[raw]) return;
                if(kind=="zoom") {
                    if(!e.TryGetCurrentPattern(RangeValuePattern.Pattern,out pattern)) return;
                    var p=(RangeValuePattern)pattern; var r=p.Current;
                    double current=r.Value;
                    if(range!=current.ToString(CultureInfo.InvariantCulture) || !b.Zoom(r.Minimum,r.Maximum,r.SmallChange,current,r.IsReadOnly)) return;
                    b.Dispatch=p.SetValue;
                } else if(kind!="format" && e.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pattern)) {
                    var p=(SelectionItemPattern)pattern;
                    bool on=p.Current.IsSelected;
                    if(selected!=on.ToString() || !parent.Equals(p.Current.SelectionContainer) ||
                        !parent.TryGetCurrentPattern(SelectionPattern.Pattern,out pattern) || ((SelectionPattern)pattern).Current.CanSelectMultiple) return;
                    b.Switch(on,true); b.Dispatch=delegate { p.Select(); };
                } else {
                    if(note) issues[id]="VIEW_NO_TOGGLE";
                    if(role!="Button" && role!="CheckBox" || !e.TryGetCurrentPattern(TogglePattern.Pattern,out pattern)) return;
                    if(note) issues[id]="VIEW_TOGGLE_STATE";
                    var p=(TogglePattern)pattern; var state=p.Current.ToggleState;
                    if(toggle!=state.ToString() || (state!=ToggleState.On && state!=ToggleState.Off)) return;
                    b.Switch(state==ToggleState.On,false); b.Dispatch=delegate { p.Toggle(); };
                }
                fields.Add(id,b);
            } catch(InvalidOperationException) { App=ViewApp.None; }
              catch(NotSupportedException) { App=ViewApp.None; }
              catch(COMException) { App=ViewApp.None; }
        }
        internal bool Blank() {
            if(App!=ViewApp.Note) return true;
            reason="VIEW_DOCUMENT";
            if(Document==null || !Usable(Document)) return false;
            reason="VIEW_BLANK_UNVERIFIED";
            object pattern;
            bool supported=false;
            if(Document.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)) {
                var value=((ValuePattern)pattern).Current;
                if(value.IsReadOnly || value.Value!="") return false;
                supported=true;
            }
            if(Document.TryGetCurrentPattern(TextPattern.Pattern,out pattern)) {
                var range=((TextPattern)pattern).DocumentRange;
                string text=range.GetText(2);
                if(text!="" && text!="\r") return false;
                var readOnly=range.GetAttributeValue(TextPattern.IsReadOnlyAttribute);
                if(!false.Equals(readOnly) && !(supported && readOnly==AutomationElement.NotSupported)) return false;
                supported=true;
            }
            return supported;
        }
        internal void Seal(BinaryWriter w,BinaryWriter s) {
            if(requireTab && App==ViewApp.Note && (tabs!=1 || untitled!=1)){reason="VIEW_TAB_UNVERIFIED";App=ViewApp.None;return;}
            if(App==ViewApp.None || fields.Count==0) return;
            try { if(!Blank()) { App=ViewApp.None; return; } }
            catch(InvalidOperationException) { App=ViewApp.None; return; }
            catch(NotSupportedException) { App=ViewApp.None; return; }
            catch(COMException) { App=ViewApp.None; return; }
            VerifiedBlank=App==ViewApp.Note;
            foreach(var pair in fields) {
                var b=pair.Value;
                if(duplicates.Contains(Key(b.Kind,b.Name))) continue;
                foreach(var writer in new[]{w,s}) {
                    writer.Write(pair.Key); writer.Write(b.Parent); writer.Write(b.Kind); writer.Write(b.Mode); writer.Write(b.State);
                    writer.Write(b.Min); writer.Write(b.Max); writer.Write(b.Step);
                }
            }
        }
        internal void Describe(Json item) {
            ViewBinding b;
            var id=(string)item["identity"];
            if(App==ViewApp.None || !fields.TryGetValue(id,out b) || duplicates.Contains(Key(b.Kind,b.Name))) {
                if(note && ViewKind(ViewApp.Note,(string)item["role"],(string)item["name"],"",true)=="format")
                    item["viewReason"]=App==ViewApp.None?reason:fields.ContainsKey(id)?"VIEW_DUPLICATE":issues.ContainsKey(id)?issues[id]:"VIEW_FILTERED";
                return;
            }
            b.Describe(item);
        }
        internal ViewBinding Find(string id) {
            ViewBinding b;
            Guard(App!=ViewApp.None && fields.TryGetValue(id,out b) && b.Public,"CONTROL_DENIED");
            return fields[id];
        }
        internal ViewBinding TaskField(string id) {
            ViewBinding b;
            return App!=ViewApp.None && fields.TryGetValue(id,out b) && b.Public ? b : null;
        }
        internal void CheckStatus(ViewMap after,ViewBinding action,string value) {
            Guard((FormatStatus==after.FormatStatus && StatusIdentity==after.StatusIdentity) ||
                (App==ViewApp.Note && after.App==App && FormatStatus=="纯文本" && after.FormatStatus=="已编排格式" &&
                 action.Kind=="format" && action.State=="off" && value=="on"),"READ_CONTEXT");
        }
    }
    static string ViewIdentity(AutomationElement e) {
        return e.Current.ProcessId+":"+e.Current.NativeWindowHandle+":"+String.Join(".",e.GetRuntimeId());
    }
    struct LastInput { public uint size,time; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    static uint ViewInput(IntPtr h) {
        var input=new LastInput{size=8};
        Guard(GetForegroundWindow()==h && IsWindowEnabled(h) && GetLastInputInfo(ref input),"TAKEOVER");
        foreach(int key in new[]{1,2,4,5,6,16,17,18,27,91,92}) Guard(GetAsyncKeyState(key)>=0,"TAKEOVER");
        return input.time;
    }
    // Only the reader is repeatable. Never give the polling loop a dispatch callback.
    static ViewBinding StableFormat(string value,Func<ViewBinding> read,Action protect,Func<long> elapsed,Action wait,Func<string> stamp,Func<bool> tipWait=null) {
        string previous=null;
        int limit=4500;
        for(int i=0;i<8;i++) {
            protect(); wait(); protect();
            Guard(elapsed()<limit,"READ_TIMEOUT");
            ViewBinding current;
            try {current=read();}
            catch(InvalidOperationException) {
                if(controlStage!="PAINT_TEXT_REFRESH" && controlStage!="PAINT_PENDING")throw;
                Guard(controlStage!="PAINT_PENDING" || previous==null,"READ_MISMATCH");
                if(controlStage=="PAINT_PENDING" && tipWait!=null && tipWait())limit=9500;
                controlStage="READ_UNSTABLE";previous=null;protect();continue;
            }
            protect();
            Guard(elapsed()<limit,"READ_TIMEOUT");
            Guard(current.State=="on" || current.State=="off","READ_MISMATCH");
            if(current.State!=value){
                Guard(previous==null,"READ_MISMATCH");
                continue;
            }
            var now=stamp();
            Guard(!String.IsNullOrEmpty(now),"READ_FAILED");
            if(previous==now)return current;
            previous=now;
        }
        Guard(false,previous==null?"READ_MISMATCH":"READ_UNSTABLE");return null;
    }
    // Only discard stale UIA snapshots. Security rejections and all other errors propagate.
    static ViewBinding StableZoom(Func<ViewBinding> read,Action protect,Action wait,Func<long> elapsed,Func<string> stamp,Func<ViewBinding,bool> reached){
        string prior=null;int stale=0;
        for(int i=0;i<4;i++){
            for(int j=0;j<(i==0?10:1);j++){protect();wait();protect();}
            Guard(elapsed()<6500,"READ_TIMEOUT");
            ViewBinding current;
            try {current=read();}
            catch(ElementNotAvailableException){
                protect();prior=null;
                Guard(++stale<=2 && i<3,"READ_STALE");
                continue;
            }
            protect();Guard(elapsed()<6500,"READ_TIMEOUT");
            Guard(reached(current),"READ_MISMATCH");
            string pair=stamp();Guard(!String.IsNullOrEmpty(pair),"READ_FAILED");
            if(prior==pair)return current;
            prior=pair;
        }
        Guard(false,"READ_UNSTABLE");return null;
    }
    static ViewBinding ViewOnce(ViewBinding before,string value,Action check,Func<ViewBinding> read) {
        Guard(before.Public && before.Goals.ContainsKey(value),"CONTROL_DENIED");
        check();
        controlStage="ACTION_FAILED";
        before.Dispatch(before.Goals[value]);
        controlStage="VERIFY_FAILED";
        var result=read();
        Guard(before.Reached(result,value),"VERIFY_FAILED");
        return result;
    }
    static string InputEpoch(uint input) { return input.ToString(CultureInfo.InvariantCulture); }
    static void CheckEpoch(string expected,uint current) {
        Guard(expected==null || expected==InputEpoch(current),"TAKEOVER");
    }
    static void CheckViewMap(Json map,string stamp,string taskStamp) {
        Guard(stamp.Equals(map["stamp"]) && (taskStamp==null || taskStamp.Equals(map["taskStamp"])),"CHANGED");
    }
    static Json ViewControl(Json request) {
        return ViewControlCore(request,false);
    }
    static Json ViewControlCore(Json request,bool choiceChecked) {
        controlStage="INVALID_REQUEST";
        var target=(Json)request["target"];
        string id=(string)request["identity"],stamp=(string)request["stamp"],value=(string)request["value"];
        bool epoch=request.ContainsKey("inputEpoch"),task=request.ContainsKey("taskStamp");
        string expected=epoch?request["inputEpoch"] as string:null, taskStamp=task?request["taskStamp"] as string:null;
        uint parsed;
        Guard((!epoch || (uint.TryParse(expected,NumberStyles.None,CultureInfo.InvariantCulture,out parsed) && InputEpoch(parsed)==expected)) &&
            (!task || (taskStamp!=null && taskStamp.Length==44)) && request.Count==4+(epoch?1:0)+(task?1:0) &&
            target.Count==5 && !String.IsNullOrEmpty(id) && stamp.Length==44 &&
            (value=="on" || value=="off" || value=="up" || value=="down" || Array.IndexOf(percentages,value)>=0),"INVALID_REQUEST");
        var h=new IntPtr(long.Parse((string)target["hwnd"],CultureInfo.InvariantCulture));
        Guard(h!=IntPtr.Zero,"INVALID_REQUEST");
        uint input=ViewInput(h);
        CheckEpoch(expected,input);
        VisualTarget(h,target);
        var app=TrustedView(h,target);
        Guard(app!=ViewApp.None,"APP_DENIED");
        var first=new ViewMap();
        CheckViewMap(MapState(h,target,views:first,taskView:task),stamp,taskStamp);
        if(epoch) CheckEpoch(expected,ViewInput(h));
        var original=first.Find(id);
        if(app==ViewApp.Paint && original.Role=="ListItem" && original.Kind=="tool") {
            Guard(task && epoch && value=="on" && original.Mode=="select","CONTROL_DENIED");
            if(!choiceChecked) {
                var evidence=ChoiceEvidence(h,target);
                return PaintChoiceOnce(target,id,stamp,taskStamp,(string)evidence["choiceStamp"],expected);
            }
        } else Guard(!choiceChecked,"CHANGED");
        var live=new ViewMap();
        List<TaskNode> baseline=null;
        CheckViewMap(MapState(h,target,views:live,taskView:task,trace:n=>baseline=n),stamp,taskStamp);
        var b=live.Find(id);
        Guard(original.Same(b) && original.State==b.State,"CHANGED");
        Json verified=null;
        string phase="before";
        Action protect=delegate {Guard(ViewInput(h)==input,"TAKEOVER");};
        bool pencilTask=task && app==ViewApp.Paint && b.Kind=="tool" && b.Name=="铅笔" && value=="on";
        bool zoomTask=task && app==ViewApp.Paint && b.Kind=="zoom" && b.Name=="缩放" && b.State=="100" && value=="up" && b.Goals.ContainsKey(value) && b.Goals[value]==101;
        bool noteTask=task && app==ViewApp.Note && b.Kind=="format" && b.State=="off" && value=="on" && b.Name=="加粗(Ctrl+B)";
        string rebuiltStamp=null;
        var timing=new System.Diagnostics.Stopwatch();int samples=0;string delta=null;Json changes=null;
        Func<ViewBinding> sample=delegate {
            samples++;delta=null;changes=null;
            protect();
            var after=new ViewMap();
            List<TaskNode> observed=null;
            verified=MapState(h,target,views:after,taskView:task,trace:n=>observed=n);
            protect();
            bool rebuilt=false;
            if(task) {
                if(noteTask && !taskStamp.Equals(verified["taskStamp"])) {
                    Guard(live.VerifiedBlank && after.VerifiedBlank && after.App==app && !Object.Equals(live.Document,after.Document),"READ_DOCUMENT");
                    delta=NoteRebuild(baseline,observed,id);
                    Guard(delta=="READY","READ_CONTEXT");
                    string nextStamp=(string)verified["taskStamp"];
                    Guard(rebuiltStamp==null || rebuiltStamp==nextStamp,"READ_DOCUMENT");
                    rebuiltStamp=nextStamp;rebuilt=true;
                } else if(!taskStamp.Equals(verified["taskStamp"])) {
                    if(app==ViewApp.Note)delta=NoteDifference(live,baseline,after,observed);
                    Guard((pencilTask || zoomTask) && after.App==app,"READ_CONTEXT");
                    if(zoomTask){
                        var from=live.PaintNodes.ToArray();var to=after.PaintNodes.ToArray();
                        delta=ZoomChange(from,to,id);
                        if(delta!="READY"){
                            protect();changes=ZoomEvidence(from,to,id);protect();
                        }
                    }
                    else {
                        changes=new Json();
                        delta=PencilChange(live.PaintNodes,after.PaintNodes,id,changes);
                    }
                    Guard(delta!="PENDING","PAINT_PENDING");
                    Guard(delta=="READY","READ_CONTEXT");
                }
                Guard(rebuiltStamp==null || rebuilt,"READ_DOCUMENT");
                if(app==ViewApp.Note)delta=live.FormatStatus==after.FormatStatus?"STATUS_ID":"STATUS_DIRECTION";
                live.CheckStatus(after,b,value);
                if(app==ViewApp.Note)delta=null;
            }
            Guard(after.App==app,"READ_CONTEXT");
            Guard(rebuilt || Object.Equals(live.Document,after.Document),"READ_DOCUMENT");
            var current=after.Find(id);
            Guard(b.Same(current),"READ_IDENTITY");
            return current;
        };
        ViewBinding result;
        try { result=ViewOnce(b,value,delegate {
            var e=b.Node; var c=e.Current;
            Guard(Usable(e) && ViewIdentity(e)==id && c.Name==b.Name && c.AutomationId==b.Aid && c.ControlType.ProgrammaticName=="ControlType."+b.Role &&
                ViewIdentity(TreeWalker.RawViewWalker.GetParent(e))==b.Parent && live.Blank(),"CHANGED");
            if(b.Kind=="zoom") {
                var p=((RangeValuePattern)e.GetCurrentPattern(RangeValuePattern.Pattern)).Current;
                Guard(!p.IsReadOnly && p.Minimum==b.Min && p.Maximum==b.Max && p.Value==b.Current && (b.Mode!="relative" || p.SmallChange==b.Step),"CHANGED");
            } else if(b.Mode=="select") {
                var selection=SelectionOf(e).Current;
                var container=selection.SelectionContainer;
                Guard(!selection.IsSelected && container!=null && ViewIdentity(container)==b.Parent &&
                    !((SelectionPattern)container.GetCurrentPattern(SelectionPattern.Pattern)).Current.CanSelectMultiple,"CHANGED");
            }
            else Guard(((TogglePattern)e.GetCurrentPattern(TogglePattern.Pattern)).Current.ToggleState==(value=="on"?ToggleState.Off:ToggleState.On),"CHANGED");
            VisualTarget(h,target);
            Guard(TrustedView(h,target)==app && ViewInput(h)==input,"TAKEOVER");
            phase="dispatch";
        },delegate {
            phase="verify";
            if(zoomTask){
                timing.Start();
                return StableZoom(sample,protect,()=>System.Threading.Thread.Sleep(125),()=>timing.ElapsedMilliseconds,
                    ()=> (string)verified["taskStamp"]+(string)verified["stableStamp"],current=>b.Reached(current,value));
            }
            if(b.Kind!="format" && b.Kind!="tool")return sample();
            timing.Start();
            return StableFormat(value,sample,protect,()=>timing.ElapsedMilliseconds,delegate {
                int waits=pencilTask && samples==0?8:1;
                for(int i=0;i<waits;i++){ System.Threading.Thread.Sleep(125);protect(); }
            },()=> (string)verified["stableStamp"]+(task?(string)verified["taskStamp"]:""),()=>pencilTask && changes!=null && changes.ContainsKey("tipWait"));
        });
        if(epoch) CheckEpoch(expected,ViewInput(h));
        } catch(Exception) {
            if(phase=="before")throw;
            string code=phase=="dispatch"?"DISPATCH_UNCERTAIN":controlStage;
            var failure=new Json{{"ok",false},{"phase",phase},{"reason",code},{"mayHaveExecuted",true},{"retry",false}};
            if((pencilTask || zoomTask || (task && app==ViewApp.Note && code=="READ_CONTEXT")) && samples>0)failure["readback"]=new Json{{"field",delta??"SAMPLE"},{"sample",samples},{"ms",Math.Min(60000L,timing.ElapsedMilliseconds)}};
            if(changes!=null)((Json)failure["readback"])["nodes"]=changes;
            return failure;
        }
        var reply=new Json{{"ok",true},{"verified",true},{"stableStamp",verified["stableStamp"]},{"state",result.State}};
        if(rebuiltStamp!=null)reply["noteStamp"]=rebuiltStamp;
        else if(task && !taskStamp.Equals(verified["taskStamp"]))reply[zoomTask?"zoomStamp":"pencilStamp"]=verified["taskStamp"];
        return reply;
    }
}
