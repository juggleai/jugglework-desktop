using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using Json=System.Collections.Generic.Dictionary<string,object>;

static partial class ReadOnly {
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attr,out Bounds bounds,int size);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);

    static readonly Regex sensitive=new Regex(
        @"登录|登陆|登入|注册|密码|口令|密钥|验证码|验证身份|身份验证|付款|支付|收银|结账|转账|银行|信用卡|钱包|凭据|助记词|安全码|授权|令牌|解锁|用户帐户控制|用户账户控制|"+
        @"login|logon|signin|signup|password|passwd|passcode|passkey|credential|authentication|verificationcode|onetimecode|payment|paynow|checkout|creditcard|debitcard|banking|wallet|privatekey|apikey|securitycode|twofactor|windowssecurity|useraccountcontrol|enterpin|^(pay|pin|otp|cvv|cvc|2fa|mfa)$",
        RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    static void CheckLabel(string label) {
        Guard(label!=null && label.Length<=4096 && !sensitive.IsMatch(Regex.Replace(label.Normalize(NormalizationForm.FormKC),@"[^\p{L}\p{N}]","")),"SENSITIVE");
    }
    static readonly Regex deniedWindow=new Regex(
        @"浏览器|终端|命令提示符|命令行|凭证|管理|权限|安全中心|系统设置|控制面板|注册表|远程桌面|账户|帐户|"+
        @"browser|chrome|chromium|msedge|microsoftedge|firefox|brave|^opera$|vivaldi|iexplore|webview|terminal|powershell|pwsh|cmd|conhost|console|commandprompt|putty|wsl|bash|mintty|credential|vault|keepass|bitwarden|1password|admin|management|manager|taskmgr|regedit|mmc|settings|controlpanel|security|permissions|consent|mstsc|remotedesktop|https?://",
        RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    static bool FolderHost(string path,string cls) {
        return cls=="CabinetWClass" && String.Equals(path,Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe"),StringComparison.OrdinalIgnoreCase);
    }
    static bool DeniedPart(string part) {
        return deniedWindow.IsMatch(Regex.Replace(part.Normalize(NormalizationForm.FormKC),@"[\s_\-\p{Cf}]",""));
    }
    static bool DeniedTitle(string title,bool folder) {
        // Strip only Explorer's exact localized product caption, never the directory name.
        if(folder) title=Regex.Replace(title,@"(?:\A| - )(?:文件资源管理器|资源管理器|File Explorer)\z","");
        return DeniedPart(title);
    }
    static void VisualTarget(IntPtr h,Json target) {
        controlStage="STALE_TARGET";
        Verify(h,target);
        Guard(target.Count==(target.ContainsKey("calculatorPid")?7:5),"INVALID_TARGET");
        string app=(string)target["app"];
        CheckLabel(app); CheckLabel((string)target["title"]);
        var cls=new StringBuilder(256);
        Guard(GetClassName(h,cls,cls.Capacity)>0,"WINDOW_DENIED");
        Guard(!DeniedPart(app),"APP_DENIED_PROCESS");
        Guard(!DeniedPart(cls.ToString()),"APP_DENIED_CLASS");
        bool folder=app.Equals("explorer",StringComparison.OrdinalIgnoreCase);
        if(folder || cls.ToString()=="CabinetWClass") {
            var p=OpenProcess(0x1000,false,(int)target["pid"]);
            Guard(p!=IntPtr.Zero,"APP_DENIED_HOST");
            try {
                int n=32768;var path=new StringBuilder(n);
                Guard(folder && QueryFullProcessImageName(p,0,path,ref n) && FolderHost(path.ToString(),cls.ToString()),"APP_DENIED_HOST");
            } finally { CloseHandle(p); }
        }
        Guard(!DeniedTitle((string)target["title"],folder),"APP_DENIED_TITLE");
#if HANDSFREE_RELEASE
        Guard(!app.Equals("JWRequest",StringComparison.OrdinalIgnoreCase) && !app.Equals("JWChecklist",StringComparison.OrdinalIgnoreCase),"APP_DENIED");
#else
        if(app.Equals("JWRequest",StringComparison.OrdinalIgnoreCase)) DraftWindow(h,target,"JWRequest",RequestTitle);
        if(app.Equals("JWChecklist",StringComparison.OrdinalIgnoreCase)) DraftWindow(h,target,"JWChecklist","JWChecklist · 本地清单预览");
#endif
    }

    static readonly HashSet<string> mapRoles=new HashSet<string>{"Button","CheckBox","ComboBox","Edit","Document","Hyperlink","ListItem","MenuItem","RadioButton","Slider","Spinner","TabItem","TreeItem","DataItem","SplitButton","Text"};
    static string PatternState(AutomationElement e,AutomationProperty property) {
        var value=e.GetCurrentPropertyValue(property,true);
        return value==AutomationElement.NotSupported?"":Convert.ToString(value,CultureInfo.InvariantCulture);
    }
    // Freeze the same UIA sample, but mask values only after Seal and CompactMap
    // have proved that a unique, trusted binding actually exposes its state.
    sealed class TaskNode {
        internal AutomationElement Source;
        internal IntPtr PaintRoot;
        internal bool Inert=false;
        internal bool HoverVerified;
        internal string Id,Parent,Role,Name,Aid,Toggle,Selected,Expand,Range;
        internal bool Enabled,Hidden,Area,Visible,InStatus,Passive;
        internal bool VisibleWithoutState() {
            return Enabled && !Hidden && Area && Visible && Toggle=="" && Selected=="" && Expand=="" && Range=="";
        }
        internal void Write(BinaryWriter w,ViewMap views,ViewBinding field,TaskNode paneLabel=null) {
            bool status=views.App==ViewApp.Note && views.VerifiedBlank && (InStatus || this==paneLabel) && VisibleWithoutState() &&
                ((Role=="Text" && Name=="纯文本") || (Role=="Button" && Name=="已编排格式"));
            w.Write(Parent); w.Write(status);
            if(status) {
                Guard(views.FormatStatus==null,"AMBIGUOUS_IDENTITY");
                views.FormatStatus=Name; views.StatusIdentity=Id+":"+Aid;
                return;
            }
            w.Write(Id); w.Write(Role); w.Write(Name); w.Write(Aid);
            w.Write(Enabled); w.Write(Hidden); w.Write(Area); w.Write(Visible);
            if(views.App==ViewApp.Paint){w.Write(Passive);w.Write(HoverVerified);}
            string kind=field==null?"":field.Kind;
            w.Write(kind);
            if(field!=null) {
                w.Write(field.Mode); w.Write(field.Min); w.Write(field.Max); w.Write(field.Step);
            }
            bool tool=kind=="tool";
            w.Write(kind=="format" || (tool && field.Mode=="toggle") ? "" : Toggle);
            w.Write(tool && field.Mode=="select" ? "" : Selected);
            w.Write(Expand); w.Write(kind=="zoom"?"":Range);
        }
    }
    // Compare the actual transition, not the compact map's display numbers.
    static bool PencilDelta(List<TaskNode> before,List<TaskNode> after,string id) {
        return PencilChange(before,after,id)=="READY";
    }
    static Json NodeCounts(TaskNode[] nodes,Func<TaskNode,bool> decoration) {
        var counts=new Json();
        foreach(var n in nodes){
            string role=decoration(n)?"Decoration":n.Role;
            switch(role){
                case "Decoration":case "Text":case "Group":case "Custom":case "Pane":case "Button":case "Slider":case "ListItem":case "RadioButton":break;
                default:role="Other";break;
            }
            counts[role]=counts.ContainsKey(role)?(int)counts[role]+1:1;
        }
        return new Json{{"count",nodes.Length},{"roles",counts}};
    }
    static bool TipPattern(string role,int pattern,bool readOnly,bool modal) {
        // A Window provider is not inert: it may only qualify for a wait, never acceptance.
        if(pattern==WindowPattern.Pattern.Id)return role=="Window" && !modal;
        if(role!="ToolTip" && role!="Text")return false;
        return pattern==TextPattern.Pattern.Id || (pattern==ValuePattern.Pattern.Id && readOnly);
    }
    static string TipCheck(TaskNode n,AutomationPattern[] patterns) {
        var e=n.Source;var c=e.Current;int pid;
        if(n.PaintRoot==IntPtr.Zero || GetWindowThreadProcessId(n.PaintRoot,out pid)==0 || c.ProcessId!=pid ||
           ViewIdentity(e)!=n.Id || VisualRole(c.ControlType)!=n.Role || ViewIdentity(TreeWalker.RawViewWalker.GetParent(e))!=n.Parent)return "OWNER";
        if(c.NativeWindowHandle!=0){
            int owner;var child=new IntPtr(c.NativeWindowHandle);
            if(GetWindowThreadProcessId(child,out owner)==0 || owner!=pid || GetAncestor(child,3)!=n.PaintRoot)return "OWNER";
        }
        if(c.IsPassword || c.IsKeyboardFocusable || c.HasKeyboardFocus)return "FOCUS";
        foreach(var pattern in patterns){
            bool readOnly=pattern.Id==ValuePattern.Pattern.Id && ((ValuePattern)e.GetCurrentPattern(ValuePattern.Pattern)).Current.IsReadOnly;
            bool modal=pattern.Id==WindowPattern.Pattern.Id && ((WindowPattern)e.GetCurrentPattern(WindowPattern.Pattern)).Current.IsModal;
            if(!TipPattern(n.Role,pattern.Id,readOnly,modal))return modal?"MODAL":"PATTERN";
        }
        return "WAIT";
    }
    // A passive tooltip may delay verification, never satisfy it. Indices are local to this sample.
    static bool PaintOverlay(TaskNode[] added,HashSet<string> retained,Json changes) {
        if(added.Length==0 || added.Length>8)return false;
        var shape=new List<Json>();int tips=0,roots=0,texts=0;bool safe=true;
        bool exact=added.Select(n=>n.Role).SequenceEqual(new[]{"Pane","Pane","Window","ToolTip","Text"});
        bool waitOnly=exact;
        for(int i=0;i<added.Length;i++) {
            var n=added[i];int parent=Array.FindIndex(added,p=>p.Id==n.Parent);
            if(parent<0){roots++;safe &= retained.Contains(n.Parent);}
            else safe &= parent<i && added[parent].Role!="Text";
            string role=n.Role;
            switch(role){
                case "ToolTip":tips++;break;
                case "Text":texts++;break;
                case "Pane":case "Group":break;
                case "Window":case "Image":case "Custom":case "Button":case "Edit":case "Menu":safe=false;break;
                default:role="Other";safe=false;break;
            }
            bool inert=n.Inert;
            string gate=inert?"WAIT":"PATTERN";
            if(n.Source!=null){
                var c=n.Source.Current;
                var patterns=n.Source.GetSupportedPatterns();
                inert=!c.IsPassword && !c.IsKeyboardFocusable && !c.HasKeyboardFocus && patterns.Length==0;
                if(exact)gate=TipCheck(n,patterns);
            }
            bool plain=!n.InStatus && String.IsNullOrEmpty(n.Toggle) && String.IsNullOrEmpty(n.Selected) && String.IsNullOrEmpty(n.Range) && String.IsNullOrEmpty(n.Expand);
            safe &= inert && plain;
            waitOnly &= parent==i-1 && (i!=0 || retained.Contains(n.Parent)) && plain && gate=="WAIT";
            var info=new Json{{"role",role},{"parent",parent},{"inert",inert}};
            if(exact)info["gate"]=gate;
            shape.Add(info);
        }
        if(changes!=null)changes["shape"]=shape;
        if(waitOnly && changes!=null)changes["tipWait"]=true;
        return waitOnly || (safe && roots==1 && tips==1 && texts==1);
    }
    static void MarkPaintTip(List<TaskNode> nodes){
        var tips=nodes.Where(n=>n.Role=="ToolTip").ToArray();
        if(tips.Length!=1)return;
        int index=nodes.IndexOf(tips[0])-3;
        if(index<1 || index+5>nodes.Count)return;
        var chain=nodes.GetRange(index,5).ToArray();
        if(!HoverChain(chain))return;
        var ids=new HashSet<string>(chain.Select(n=>n.Id));
        if(nodes.Count(n=>ids.Contains(n.Parent))!=4)return;
        foreach(var n in chain){
            var ps=n.Source.GetSupportedPatterns();
            if(!HoverModes(n.Role,ps.Select(p=>p.Id).ToArray()) || n.InStatus || n.Toggle!="" || n.Selected!="" || n.Range!="" || n.Expand!="")return;
            if(TipCheck(n,ps)!=(n.Role=="Pane"?"WAIT":"PATTERN"))return;
        }
        foreach(var n in chain)n.HoverVerified=true;
    }
    static string PencilChange(List<TaskNode> before,List<TaskNode> after,string id,Json changes=null) {
        var parents=new HashSet<string>(before.Concat(after).Select(n=>n.Parent));
        var custom=new HashSet<string>(before.Where(n=>n.Role=="Custom").Select(n=>n.Id));
        custom.IntersectWith(after.Where(n=>n.Role=="Custom").Select(n=>n.Id));
        Func<TaskNode,bool> transient=n=>n.Role=="Text" && n.Passive && !n.InStatus && custom.Contains(n.Parent) && !parents.Contains(n.Id);
        var oldIds=new HashSet<string>(before.Select(n=>n.Id));
        var newIds=new HashSet<string>(after.Select(n=>n.Id));
        var added=after.Where(n=>!oldIds.Contains(n.Id)).ToArray();
        var removed=before.Where(n=>!newIds.Contains(n.Id)).ToArray();
        if(changes!=null){
            var tool=after.FirstOrDefault(n=>n.Id==id && n.Role=="Button" && n.Name=="铅笔");
            changes["pencil"]=tool==null?"unknown":tool.Toggle=="On"?"on":tool.Toggle=="Off"?"off":"unknown";
            changes["added"]=NodeCounts(added,transient);
            changes["removed"]=NodeCounts(removed,transient);
        }
        if(oldIds.Count!=before.Count || newIds.Count!=after.Count)return "DUPLICATE";
        bool hover=HoverChain(added) && oldIds.Contains(added[0].Parent) && added.All(n=>n.HoverVerified) && !before.Any(n=>n.Role=="ToolTip");
        bool overlay=!hover && PaintOverlay(added,oldIds,changes);
        if(added.Length>0 && removed.Length>0)return "IDENTITY";
        var diff=added.Length>0?added:removed;
        if(!hover && !overlay && (diff.Length>2 || diff.Any(n=>!transient(n) || n.Parent!=diff[0].Parent)))return "COUNT";
        // Only compare retained nodes, in original order, after validating the entire delta.
        var a=before.Where(n=>newIds.Contains(n.Id)).ToArray();
        var b=after.Where(n=>oldIds.Contains(n.Id)).ToArray();
        int pencil=0,brush=0,group=0,size=0;
        for(int i=0;i<a.Length;i++) {
            var x=a[i];var y=b[i];
            if(x.Id!=y.Id)return "IDENTITY";
            if(x.Parent!=y.Parent || x.Aid!=y.Aid || x.Role!=y.Role)return "BINDING";
            if(x.Enabled!=y.Enabled || x.Passive!=y.Passive || x.Expand!=y.Expand || x.HoverVerified!=y.HoverVerified)return "ACCESS";
            if(x.Hidden!=y.Hidden || x.Area!=y.Area || x.Visible!=y.Visible)return "VISIBILITY";
            if(x.Toggle!=y.Toggle){
                if(x.Id!=id || x.Role!="Button" || x.Name!="铅笔" || x.Toggle!="Off" || y.Toggle!="On")return "TOGGLE";
                pencil++;
            }
            if(x.Selected!=y.Selected){
                if(x.Role!="RadioButton" || x.Name!="画笔" || x.Selected!="True" || y.Selected!="False")return "SELECTION";
                brush++;
            }
            if(x.Name!=y.Name){
                if(x.Role!="Group" || !x.Name.Contains("画笔") || !y.Name.Contains("铅笔") || !a.Any(p=>p.Id==x.Parent && p.Role=="Pane"))return x.Role=="Text"?"TEXT":"NAME";
                group++;
            }
            if(x.Range!=y.Range){
                double oldSize,newSize;
                if(x.Role!="Slider" || x.Name!="大小" || !double.TryParse(x.Range,NumberStyles.Float,CultureInfo.InvariantCulture,out oldSize) || !double.TryParse(y.Range,NumberStyles.Float,CultureInfo.InvariantCulture,out newSize) || !(oldSize>=0 && oldSize<=10000 && newSize>=0 && newSize<=10000))return "RANGE";
                size++;
            }
        }
        if(pencil>1 || brush>1 || group>1 || size>1)return "DUPLICATE";
        if(overlay)return pencil==1?"PENDING":"UNRELATED";
        if(pencil==1 && brush==1 && group==1)return "READY";
        return pencil+brush+group>0?"PENDING":"UNRELATED";
    }
    // Some Notepad versions expose the status strip as a Pane. Only the
    // format label may change representation; keep the pane and count bound.
    static TaskNode NotePaneLabel(List<TaskNode> nodes,ViewMap views) {
        if(views.App!=ViewApp.Note || !views.VerifiedBlank) return null;
        TaskNode label=null,count=null;
        foreach(var n in nodes) {
            if(n.Name=="纯文本" || n.Name=="已编排格式") {
                if(label!=null || n.InStatus) return null;
                label=n;
            }
            if(n.Name=="0 个字符") {
                if(count!=null || n.Role!="Text" || !n.VisibleWithoutState()) return null;
                count=n;
            }
        }
        if(label==null || count==null || String.IsNullOrEmpty(label.Parent) || label.Parent!=count.Parent) return null;
        return nodes.Any(n=>n.Id==label.Parent && n.Role=="Pane" && n.Visible && n.Area && !n.Hidden && n.Enabled)
            ? label : null;
    }
    // Diagnostic only. Compare the fields serialized by TaskNode.Write, not UIA values on live elements.
    static string NoteDifference(ViewMap a,List<TaskNode> left,ViewMap b,List<TaskNode> right) {
        if(a.App!=b.App)return "APP";
        if(left.Count!=right.Count)return left.Count<right.Count?"ADDED":"REMOVED";
        var ids=new HashSet<string>(right.Select(n=>n.Id));
        for(int i=0;i<left.Count;i++) {
            var x=left[i];var y=right[i];
            if(x.Parent!=y.Parent)return "PARENT";
            bool sx=a.StatusIdentity==x.Id+":"+x.Aid && a.FormatStatus==x.Name;
            bool sy=b.StatusIdentity==y.Id+":"+y.Aid && b.FormatStatus==y.Name;
            if(sx!=sy)return "STATUS_MATCH";
            if(sx)continue;
            if(x.Id!=y.Id)return ids.Contains(x.Id)?"ORDER":"IDENTITY";
            if(x.Role!=y.Role)return "ROLE";
            if(x.Name!=y.Name)return "NAME";
            if(x.Aid!=y.Aid)return "AID";
            if(x.Enabled!=y.Enabled)return "ENABLED";
            if(x.Hidden!=y.Hidden)return "HIDDEN";
            if(x.Area!=y.Area)return "AREA";
            if(x.Visible!=y.Visible)return "VISIBLE";
            var f=a.TaskField(x.Id);var g=b.TaskField(y.Id);
            if((f==null)!=(g==null))return "BINDING";
            if(f!=null && (f.Kind!=g.Kind || f.Mode!=g.Mode || f.Min!=g.Min || f.Max!=g.Max || f.Step!=g.Step))return "BINDING";
            if((f==null || f.Kind!="format") && x.Toggle!=y.Toggle)return "TOGGLE";
            if(x.Selected!=y.Selected)return "SELECTION";
            if(x.Expand!=y.Expand)return "EXPAND";
            if(x.Range!=y.Range)return "RANGE";
        }
        return "STAMP";
    }
    // Only the first bold transition in a single blank tab can replace the editor.
    // Never normalize the replacement in TaskStamp: subsequent steps bind the new tree.
    static string NoteRebuild(List<TaskNode> left,List<TaskNode> right,string target) {
        var old=left.ToDictionary(n=>n.Id);var now=right.ToDictionary(n=>n.Id);
        var minus=left.Where(n=>!now.ContainsKey(n.Id)).ToArray();
        var plus=right.Where(n=>!old.ContainsKey(n.Id)).ToArray();
        if(minus.Length!=3 || plus.Length!=5)return "COUNT";
        if(!left.Where(n=>now.ContainsKey(n.Id)).Select(n=>n.Id).SequenceEqual(right.Where(n=>old.ContainsKey(n.Id)).Select(n=>n.Id)))return "ORDER";
        foreach(var tree in new[]{left,right}){
            var tabs=tree.Where(n=>n.Role=="TabItem").ToArray();
            if(tabs.Length!=1 || !ViewMap.UntitledTab(tabs[0].Name) || !tabs[0].Enabled || tabs[0].Hidden || tabs[0].Selected!="True")return "TAB";
            if(tree.Count(n=>n.Role=="Document")!=1 || tree.Count(n=>n.Name=="0 个字符")!=1)return "DOCUMENT";
        }
        var plain=minus.FirstOrDefault(n=>n.Role=="Text" && n.Name=="纯文本" && n.Passive && n.VisibleWithoutState());
        var rich=plus.FirstOrDefault(n=>n.Role=="Button" && n.Name=="已编排格式" && n.VisibleWithoutState());
        var count=left.First(n=>n.Name=="0 个字符");
        if(plain==null || rich==null || plain.Parent!=rich.Parent || count.Parent!=plain.Parent || count.Role!="Text" || !count.VisibleWithoutState() || !now.ContainsKey(count.Id) || !old.ContainsKey(plain.Parent))return "STATUS_MATCH";
        if(left.Count(n=>n.Name=="纯文本" || n.Name=="已编排格式")!=1 || right.Count(n=>n.Name=="纯文本" || n.Name=="已编排格式")!=2)return "STATUS_MATCH";
        var captions=plus.Where(n=>n.Role=="Text" && n.VisibleWithoutState() && n.Passive && !right.Any(x=>x.Parent==n.Id)).ToArray();
        // Both children must be passive leaves. A private-use character is not
        // trusted by itself; retain its exact value in every subsequent stamp.
        if(captions.Length!=2 || captions.Any(n=>n.Parent!=rich.Id) ||
            captions.Count(n=>n.Name==rich.Name)!=1 ||
            captions.Count(n=>n.Name!=null && n.Name.Length==1 && n.Name[0]>='\uE000' && n.Name[0]<='\uF8FF')!=1 ||
            right.Count(n=>n.Parent==rich.Id)!=2)return "CAPTION";
        var from=minus.FirstOrDefault(n=>n.Role=="Document");var to=plus.FirstOrDefault(n=>n.Role=="Document");
        var p=minus.FirstOrDefault(n=>n.Role=="Pane");var q=plus.FirstOrDefault(n=>n.Role=="Pane");
        if(from==null || to==null || p==null || q==null || from.Parent!=p.Id || to.Parent!=q.Id || p.Parent!=q.Parent || !old.ContainsKey(p.Parent) || !now.ContainsKey(p.Parent) || old[p.Parent].Role!="Window")return "EDITOR_PARENT";
        if(!from.VisibleWithoutState() || !to.VisibleWithoutState() || from.Name!=to.Name || from.Aid!=to.Aid || p.Name!=q.Name || p.Aid!=q.Aid || !p.VisibleWithoutState() || !q.VisibleWithoutState())return "EDITOR_STATE";
        if(!old.ContainsKey(target) || !now.ContainsKey(target) || old[target].Role!="Button" || old[target].Name!="加粗(Ctrl+B)" || old[target].Toggle!="Off" || now[target].Toggle!="On")return "TOGGLE";
        var status=old[plain.Parent];int enabled=0;
        if(status.Role!="Pane" || status.Hidden || !status.Area || status.Enabled || !now.ContainsKey(status.Id) || !now[status.Id].Enabled)return "STATUS_PANE";
        foreach(var x in left){
            TaskNode y;if(!now.TryGetValue(x.Id,out y))continue;
            if(x.Parent!=y.Parent || x.Role!=y.Role || x.Name!=y.Name || x.Aid!=y.Aid || x.Hidden!=y.Hidden || x.Visible!=y.Visible || x.Area!=y.Area || x.Selected!=y.Selected || x.Expand!=y.Expand || x.Range!=y.Range || (x.Id!=target && x.Toggle!=y.Toggle))return "UNRELATED";
            if(x.Enabled!=y.Enabled){
                if(x.Role!="Pane" || x.Enabled || x.Hidden || !x.Area || (x!=status && x.Id!=status.Parent))return "PANE_STATE";
                enabled++;
            }
        }
        return enabled==2?"READY":"PANE_STATE";
    }
    static string TaskStamp(Json target,List<TaskNode> nodes,ViewMap views) {
        using(var buffer=new MemoryStream())
        using(var w=new BinaryWriter(buffer,Encoding.UTF8))
        using(var sha=SHA256.Create()) {
            foreach(var key in new[]{"hwnd","pid","start","title","app","calculatorPid","calculatorStart"})
                if(target.ContainsKey(key)) w.Write(Convert.ToString(target[key],CultureInfo.InvariantCulture));
            w.Write((int)views.App); w.Write(nodes.Count);
            var paneLabel=NotePaneLabel(nodes,views);
            foreach(var n in nodes) n.Write(w,views,views.TaskField(n.Id),paneLabel);
            w.Flush();
            return Convert.ToBase64String(sha.ComputeHash(buffer.GetBuffer(),0,(int)buffer.Length));
        }
    }
    static Json MapState(IntPtr h,Json target,TabCheck check=null,
#if !HANDSFREE_RELEASE
        ActionMap actions=null,
#endif
        ViewMap views=null,Action<int> diagnostic=null,bool taskView=false,Action<List<TaskNode>> trace=null) {
        VisualTarget(h,target);
#if !HANDSFREE_RELEASE
        actions=actions??new ActionMap();
        actions.Read(h,target);
#endif
        controlStage="TREE_FAILED";
        Tree tree;
        try { tree=new Tree(h,(int)target["pid"],target,visual:true); }
        catch(Exception ex) {
            if(controlStage.StartsWith("TREE_",StringComparison.Ordinal))controlStage=TreeFailure(controlStage,ex);
            throw;
        }
        Guard(tree.Safe && tree.Complete,"UNSAFE_TREE");
        if(diagnostic!=null) diagnostic(tree.UnknownCount);
        views=views??new ViewMap();
        views.Begin(h,target);
        controlStage="MAPPING";
        Bounds frame,outer;
        Guard(DwmGetWindowAttribute(h,9,out frame,16)==0,"MAPPING"); // DWMWA_EXTENDED_FRAME_BOUNDS
        Guard(GetWindowRect(h,out outer),"MAPPING");
        int width=checked(frame.right-frame.left), height=checked(frame.bottom-frame.top);
        var dpi=GetDpiForWindow(h);
        string awareness=MapAwareness(h);
        var size=Host.CaptureItem(h).Size; // No frame pool or capture session for metadata reads.
        Guard(dpi>0 && width>0 && height>0 && (long)width*height<=16777216 && size.Width==width && size.Height==height &&
            outer.left<=frame.left && outer.top<=frame.top && outer.right>=frame.right && outer.bottom>=frame.bottom,"MAPPING");
        var controls=new List<Json>();
        var identities=new HashSet<string>();
        var parents=new Dictionary<string,string>{{"",""}};
        var chrome=new HashSet<string>();
        var taskNodes=taskView?new List<TaskNode>():null;
        var statusBars=taskView?new HashSet<string>():null;
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var duplicates=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var tabs=new Dictionary<string,TabCheck>();
        string stamp,stableStamp;
        using(var stable=new MemoryStream())
        using(var s=new BinaryWriter(stable,Encoding.UTF8))
        using(var stream=new MemoryStream())
        using(var w=new BinaryWriter(stream,Encoding.UTF8))
        using(var sha=SHA256.Create()) {
            foreach(var key in new[]{"hwnd","pid","start","title","app","calculatorPid","calculatorStart"})
                if(target.ContainsKey(key)) {
                    string field=Convert.ToString(target[key],CultureInfo.InvariantCulture);
                    w.Write(field); s.Write(field);
                }
#if !HANDSFREE_RELEASE
            if(actions.Form!=null) { w.Write((string)actions.Form["stamp"]); s.Write((string)actions.Form["stamp"]); }
#endif
            w.Write(awareness); w.Write(dpi); w.Write(frame.left); w.Write(frame.top); w.Write(width); w.Write(height);
#if !HANDSFREE_RELEASE
            if(actions.Form!=null) w.Write((string)actions.Form["stamp"]);
#endif
            // Bind the entire raw tree, even nodes omitted from the compact result.
            for(int i=0;i<tree.Nodes.Count;i++) {
                controlStage=taskView?"READ_NODE":"UNSAFE_TREE";
                var e=tree.Nodes[i]; var c=e.Current; var node=tree.Elements[i];
                string role=(string)node["role"];
                int pid=c.ProcessId;
                Guard(!c.IsPassword && VisualRole(c.ControlType)==role &&
                    (pid==(int)target["pid"] || (target.ContainsKey("calculatorPid") && pid==(int)target["calculatorPid"])),"UNSAFE_TREE");
                var runtime=e.GetRuntimeId();
                Guard(runtime!=null && runtime.Length>0 && runtime.Length<=64,"NO_IDENTITY");
                int handle=c.NativeWindowHandle;
                string identity=pid+":"+handle+":"+String.Join(".",runtime);
                Guard(identities.Add(identity),"AMBIGUOUS_IDENTITY");
                var name=c.Name; var aid=c.AutomationId;
                CheckLabel(name); CheckLabel(aid);
                Guard((string)node["name"]=="" || (string)node["name"]==Limit(name,256),taskView && role=="Text" && views.App==ViewApp.Paint?"PAINT_TEXT_REFRESH":"LABEL_CHANGED");
                var r=c.BoundingRectangle;
                bool enabled=c.IsEnabled, hidden=c.IsOffscreen;
                string parent=i==0?"":(string)node["parent"],raw=(string)node["id"];
                parents.Add(raw,identity);
                if(role=="TitleBar" || chrome.Contains(parent)) chrome.Add(raw);
                views.Observe(e,role,name,aid,raw,parent,identity,hidden,enabled);
                if(role=="TabItem") {
                    string key=name.Normalize(NormalizationForm.FormKC).Trim();
                    if(!names.Add(key)) duplicates.Add(key);
                }
                w.Write(identity); w.Write(parent); w.Write(role); w.Write(name); w.Write(aid);
                w.Write(r.Left); w.Write(r.Top); w.Write(r.Width); w.Write(r.Height); w.Write(enabled); w.Write(hidden);
                w.Write(c.HasKeyboardFocus);
                var toggle=PatternState(e,TogglePattern.ToggleStateProperty);
                var selected=PatternState(e,SelectionItemPattern.IsSelectedProperty);
                var expand=PatternState(e,ExpandCollapsePattern.ExpandCollapseStateProperty);
                var range=PatternState(e,RangeValuePattern.ValueProperty);
                w.Write(toggle); w.Write(selected); w.Write(expand); w.Write(range);
                if(taskView) {
                    bool inStatus=statusBars.Contains(parent);
                    if(inStatus || role=="StatusBar") statusBars.Add(raw);
                    taskNodes.Add(new TaskNode{Id=identity,Parent=parents[parent],Role=role,Name=name,Aid=aid,
                        Enabled=enabled,Hidden=hidden,Area=!r.IsEmpty && r.Width>0 && r.Height>0,
                        Visible=handle==0 || IsWindowVisible(new IntPtr(handle)),InStatus=inStatus,
                        Toggle=toggle,Selected=selected,Expand=expand,Range=range});
                }
                // Use runtime parents, never traversal indices, for the semantic projection.
                bool passive=(role=="Text" || role=="StatusBar" || role=="Image") && !c.IsKeyboardFocusable &&
                    toggle=="" && selected=="" && expand=="" && range=="" &&
                    !true.Equals(e.GetCurrentPropertyValue(AutomationElement.IsInvokePatternAvailableProperty));
                if(taskView){
                    var entry=taskNodes[taskNodes.Count-1];
                    entry.Passive=passive;
                    if(views.App==ViewApp.Paint){entry.Source=e;entry.PaintRoot=h;}
                    if(views.App==ViewApp.Paint && role=="Text" && passive && i>0 && tree.Elements.Any(p=>(string)p["id"]==parent && (string)p["role"]=="Custom"))
                        entry.Passive=!c.HasKeyboardFocus && e.GetSupportedPatterns().Length==0;
                }
                if(!chrome.Contains(raw) && !passive) {
                    s.Write(identity); s.Write(parents[parent]); s.Write(role); s.Write(name); s.Write(aid);
                    s.Write(enabled); s.Write(hidden); s.Write(!r.IsEmpty && r.Width>0 && r.Height>0);
                    s.Write(toggle); s.Write(selected); s.Write(expand); s.Write(range);
                    s.Write(handle==0 || IsWindowVisible(new IntPtr(handle)));
                }
                if(i==0) Guard(handle==h.ToInt32() && !hidden &&
                    ((r.Left==outer.left && r.Top==outer.top && r.Right==outer.right && r.Bottom==outer.bottom) ||
                     (r.Left==frame.left && r.Top==frame.top && r.Right==frame.right && r.Bottom==frame.bottom)),"MAPPING");
                if(hidden || r.IsEmpty || r.Width<=0 || r.Height<=0 || !mapRoles.Contains(role)) continue;
                if(handle!=0) {
                    int owner; var child=new IntPtr(handle);
                    Guard(GetAncestor(child,2)==h && GetWindowThreadProcessId(child,out owner)!=0 && owner==pid,"FOREIGN_ELEMENT");
                    bool visible=IsWindowVisible(child);
                    w.Write(visible);
                    if(!visible) continue;
                }
                int x=checked((int)Math.Floor(r.Left)), y=checked((int)Math.Floor(r.Top));
                int right=checked((int)Math.Ceiling(r.Right)), bottom=checked((int)Math.Ceiling(r.Bottom));
                var confidence=CalibrateMap(h,e,role,ref x,ref y,ref right,ref bottom);
                w.Write(confidence); w.Write(x); w.Write(y); w.Write(right); w.Write(bottom);
                checked { x-=frame.left; y-=frame.top; right-=frame.left; bottom-=frame.top; }
                if(x<0 || y<0 || right>width || bottom>height || right<=x || bottom<=y) continue;
                string label=Limit((string)node["name"],64);
#if !HANDSFREE_RELEASE
                if(actions.Checklist && role=="Text" && name.StartsWith("预览：",StringComparison.Ordinal)) label="预览：";
                if(!chrome.Contains(raw)) actions.Bind(h,identity,e,role,name,enabled,w);
#endif
                if(!chrome.Contains(raw) && enabled && name==label) views.Bind(e,raw,identity,role,name,aid,toggle,selected,range);
                if(role=="Text" && label.Length==0) continue;
                if(role=="TabItem" && !String.Equals((string)target["app"],"explorer",StringComparison.OrdinalIgnoreCase) && !chrome.Contains(raw) && enabled && label==name && safeTabs.Contains(name)) {
                    var tab=TabCheck.Probe(h,e,identity,name,selected);
                    if(tab!=null) tabs.Add(identity,tab);
                }
                controls.Add(new Json{{"capabilities",new[]{"inspect"}},{"id",(controls.Count+1).ToString(CultureInfo.InvariantCulture)},{"identity",identity},
                    {"rawId",node["id"]},{"parent",i==0?"":node["parent"]},{"confidence",confidence},
                    {"role",role},{"name",label},{"enabled",enabled},{"rect",new[]{x,y,right-x,bottom-y}},
                    {"center",new[]{(x+right)/2,(y+bottom)/2}}});
            }
            views.Seal(w,s);
            w.Flush(); stamp=Convert.ToBase64String(sha.ComputeHash(stream.GetBuffer(),0,(int)stream.Length));
            s.Flush(); stableStamp=Convert.ToBase64String(sha.ComputeHash(stable.GetBuffer(),0,(int)stable.Length));
        }
        var compact=CompactMap(controls,width,height);
        foreach(var item in compact) {
#if !HANDSFREE_RELEASE
            actions.Describe(item);
#endif
            views.Describe(item);
            TabCheck tab;
            if(!tabs.TryGetValue((string)item["identity"],out tab) || duplicates.Contains(tab.Name) || !tab.Name.Equals(item["name"])) continue;
            item["capabilities"]=new[]{"inspect","selectTab"}; item["selected"]=tab.Selected;
            if(check!=null && check.Identity==tab.Identity) check.Match=tab;
        }
        VisualTarget(h,target);
        var result=new Json{{"stamp",stamp},{"stableStamp",stableStamp},{"dpi",dpi},{"awareness",awareness},{"width",width},{"height",height},{"controls",compact}};
        if(taskView) {
            if(views.App==ViewApp.Paint)MarkPaintTip(taskNodes);
            result["taskStamp"]=TaskStamp(target,taskNodes,views);
            if(views.App==ViewApp.Paint)views.PaintNodes=taskNodes;
        }
        if(taskView && trace!=null)trace(taskNodes);
        return result;
    }

    // Only intersect scoped, unique form fields with the final public map.
    // Never serialize the private form snapshot or UIA objects.
#if !HANDSFREE_RELEASE
    sealed class Binding {
        internal string Role,Name,Action,State;
        internal AutomationElement Node;
        internal bool Visible,Enabled,Allowed;
    }
    sealed class ActionMap {
        internal Json Form;
        internal bool Checklist;
        readonly Dictionary<string,Binding> fields=new Dictionary<string,Binding>();
        internal static readonly string[] Categories={"设备","软件"};
        internal void Read(IntPtr h,Json target) {
            var json=new System.Web.Script.Serialization.JavaScriptSerializer();
            Checklist=(string)target["app"]=="JWChecklist";
            if(Checklist) {
                Form=ChecklistState(h,target,json,null);
                CheckLabel((string)Form["title"]);
            } else if((string)target["app"]=="JWRequest") Form=RequestState(h,target,json,null);
            else return;
            foreach(var f in (List<Json>)Form["fields"]) {
                string key=(string)f["key"];
                var b=new Binding{Enabled=(bool)f["enabled"]};
                switch(key) {
                    case "title": b.Role="Edit"; b.Name="清单标题"; b.Action="fill"; break;
                    case "star": b.Role="CheckBox"; b.Name="标记"; b.Action="toggle"; break;
                    case "preview": b.Role="Button"; b.Name="生成预览"; b.Action="invoke"; break;
                    case "category": b.Role="ComboBox"; b.Name="类别"; b.Action="choose"; break;
                    case "普通": case "重要": case "紧急":
                        b.Role=Checklist?"ListItem":"RadioButton"; b.Name=key; b.Action="select"; break;
                    default: continue;
                }
                fields.Add((string)f["identity"],b);
            }
        }
        internal void Bind(IntPtr h,string id,AutomationElement e,string role,string name,bool enabled,BinaryWriter w) {
            Binding b;
            if(!fields.TryGetValue(id,out b) || role!=b.Role || name!=b.Name) return;
            b.Node=e;
            b.Allowed=enabled && b.Enabled && (!Checklist || (string)Form["preview"]=="");
            switch(b.Action) {
                case "fill":
                    var edit=(ValuePattern)e.GetCurrentPattern(ValuePattern.Pattern);
                    Guard(edit.Current.Value.Equals(Form["title"]),"CHANGED");
                    b.State=(string)Form["title"]==""?"empty":"filled";
                    b.Allowed &= !edit.Current.IsReadOnly && b.State=="empty"; break;
                case "toggle": b.State=(bool)Form["star"]?"on":"off"; break;
                case "select": b.State=name==(string)Form[Checklist?"priority":"urgency"]?"on":"off"; break;
                case "choose":
                    var child=new IntPtr(e.Current.NativeWindowHandle);
                    // Fixed DropDownList in JWRequest only: CB_GETCOUNT / CB_GETDROPPEDSTATE.
                    b.Allowed &= MapOwner(h,child,e.Current.ProcessId,"COMBOBOX") &&
                        MapNative.Query(child,0x146)==Categories.Length && MapNative.Query(child,0x157)==0;
                    b.State=(string)Form["category"]; break;
                case "invoke":
                    object pattern;
                    b.Allowed &= e.TryGetCurrentPattern(InvokePattern.Pattern,out pattern);
                    b.State=(string)Form["title"]==""?"needsFill":"ready";
                    b.Allowed &= b.State=="needsFill" || Regex.IsMatch((string)Form["title"],ValidTitle); break;
            }
            w.Write(b.Action); w.Write(b.State); w.Write(b.Allowed);
        }
        internal void Describe(Json item) {
            Binding b;
            if(!fields.TryGetValue((string)item["identity"],out b) || b.Node==null) return;
            b.Visible=true;
            if(b.Action=="fill") item["name"]="清单标题"; // fixed schema label, never the editor value
            if(b.Action!="invoke" || b.Allowed) item["state"]=b.State;
            if(b.Action=="choose") item["options"]=Categories;
            if(b.Allowed) item["capabilities"]=new[]{"inspect",b.Action};
        }
        internal Binding Find(string id,string action) {
            Binding b;
            Guard(fields.TryGetValue(id,out b) && b.Visible && b.Action==action,"CONTROL_DENIED");
            return b;
        }
    }
    static Json ActControl(Json request) {
        controlStage="INVALID_REQUEST";
        var target=(Json)request["target"];
        string id=(string)request["identity"],stamp=(string)request["stamp"],action=(string)request["action"],value=(string)request["value"];
        Guard(request.Count==5 && !String.IsNullOrEmpty(id) && stamp.Length==44 && value!=null &&
            (action=="invoke" && value=="" || action=="toggle" && (value=="on" || value=="off") ||
             action=="select" && value=="on" || action=="choose" && Array.IndexOf(ActionMap.Categories,value)>=0 ||
             action=="fill" && Regex.IsMatch(value,ValidTitle)),"INVALID_REQUEST");
        CheckLabel(value);
        Guard((string)target["app"]=="JWChecklist" || (string)target["app"]=="JWRequest","APP_DENIED");
        var h=new IntPtr(long.Parse((string)target["hwnd"],CultureInfo.InvariantCulture));
        var before=new ActionMap();
        Guard(stamp.Equals(MapState(h,target,actions:before)["stamp"]),"CHANGED");
        var b=before.Find(id,action);
        Guard(b.Allowed && b.State!=value && b.State!="needsFill","CONTROL_DENIED");
        var live=new ActionMap();
        live.Read(h,target);
        Guard(before.Form["stamp"].Equals(live.Form["stamp"]),"CHANGED");
        var e=b.Node;
        var locator=new SafeLocator(h,(int)target["pid"]);
        Guard(e.Current.Name==b.Name && e.Current.ControlType.ProgrammaticName=="ControlType."+b.Role &&
            locator.Check(e,e.Current.ControlType,true)==id,"CHANGED");
        controlStage="ACTION_FAILED";
        switch(action) {
            case "fill":
                var edit=(ValuePattern)e.GetCurrentPattern(ValuePattern.Pattern);
                Guard(!edit.Current.IsReadOnly && edit.Current.Value=="","CHANGED");
                edit.SetValue(value); break;
            case "toggle":
                var box=(TogglePattern)e.GetCurrentPattern(TogglePattern.Pattern);
                Guard(box.Current.ToggleState==(value=="on"?ToggleState.Off:ToggleState.On),"CHANGED");
                box.Toggle(); break;
            case "select":
                var selection=SelectionOf(e);
                Guard(!selection.Current.IsSelected,"CHANGED");
                selection.Select(); break;
            case "choose":
                int index=Array.IndexOf(ActionMap.Categories,value);
                Guard(CategoryIndex(e)!=index,"CHANGED");
                Guard(CategoryIndex(e,index)==index,"CATEGORY_FAILED"); break;
            case "invoke": ((InvokePattern)e.GetCurrentPattern(InvokePattern.Pattern)).Invoke(); break;
        }
        var after=new ActionMap();
        var verified=MapState(h,target,actions:after);
        foreach(string key in before.Checklist?new[]{"title","star","priority"}:new[]{"category","urgency"}) {
            if(key==(action=="fill"?"title":action=="toggle"?"star":action=="choose"?"category":action=="select"?(before.Checklist?"priority":"urgency"):"")) continue;
            Guard(Object.Equals(before.Form[key],after.Form[key]),"VERIFY_FAILED");
        }
        var result=after.Find(id,action);
        Guard(e.Equals(result.Node) && result.Name==b.Name,"VERIFY_FAILED");
        if(action=="invoke") {
            var f=before.Form;
            string expected=(string)f["title"]+" · "+f["priority"]+" · "+((bool)f["star"]?"已标记":"未标记");
            Guard(!result.Enabled && expected.Equals(after.Form["preview"]),"VERIFY_FAILED");
        } else Guard(action=="fill"?value.Equals(after.Form["title"]):value==result.State,"VERIFY_FAILED");
        return new Json{{"ok",true},{"verified",true},{"stableStamp",verified["stableStamp"]}};
    }

#endif
    static readonly HashSet<string> safeTabs=new HashSet<string>(StringComparer.Ordinal){
        "编辑","摘要","查看","常规","详细信息","性能","General","Details","Performance"
    };
    sealed class TabCheck {
        internal string Identity,Name,AutomationId;
        internal bool Selected;
        internal AutomationElement Element,Parent;
        internal SelectionItemPattern Pattern;
        internal TabCheck Match;

        internal static TabCheck Probe(IntPtr h,AutomationElement e,string identity,string name,string state) {
            var c=e.Current;
            if(!IsWindowEnabled(h) || c.IsPassword || !c.IsEnabled || c.IsOffscreen || c.BoundingRectangle.IsEmpty ||
                c.ControlType!=ControlType.TabItem || c.Name!=name || identity!=c.ProcessId+":"+c.NativeWindowHandle+":"+String.Join(".",e.GetRuntimeId())) return null;
            string aid=c.AutomationId;
            CheckLabel(aid);
            if(deniedWindow.IsMatch(aid) || Regex.IsMatch(aid,@"设置|链接|link|url|https?",RegexOptions.IgnoreCase)) return null;
            var parent=TreeWalker.RawViewWalker.GetParent(e);
            var p=parent.Current;
            if(p.ControlType!=ControlType.Tab || p.ProcessId!=c.ProcessId || !p.IsEnabled || p.IsOffscreen || p.IsPassword) return null;
            var child=new IntPtr(p.NativeWindowHandle);
            var cls=new StringBuilder(256);
            int owner;
            if(child==IntPtr.Zero || GetAncestor(child,2)!=h || !IsWindowVisible(child) || !IsWindowEnabled(child) ||
                GetWindowThreadProcessId(child,out owner)==0 || owner!=c.ProcessId || GetClassName(child,cls,cls.Capacity)==0 ||
                !(cls.ToString()=="SysTabControl32" || cls.ToString().StartsWith("WindowsForms10.SysTabControl32.",StringComparison.OrdinalIgnoreCase))) return null;
            object pattern;
            if(!e.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pattern)) return null;
            var selection=(SelectionItemPattern)pattern;
            bool selected=selection.Current.IsSelected;
            if(state!=selected.ToString() || !parent.Equals(selection.Current.SelectionContainer)) return null;
            return new TabCheck{Identity=identity,Name=name,AutomationId=aid,Element=e,Parent=parent,Pattern=selection,Selected=selected};
        }
    }
    static Json SelectTab(Json request) {
        controlStage="INVALID_REQUEST";
        var target=(Json)request["target"];
        var stamp=(string)request["stamp"];
        var id=(string)request["identity"];
        Guard(request.Count==3 && stamp.Length==44 && !String.IsNullOrEmpty(id),"INVALID_REQUEST");
        var h=new IntPtr(long.Parse((string)target["hwnd"],CultureInfo.InvariantCulture));
        var before=new TabCheck{Identity=id};
        Guard(stamp.Equals(MapState(h,target,before)["stamp"]),"CHANGED");
        var tab=before.Match;
        Guard(tab!=null && !tab.Selected,"TAB_DENIED");
        var live=TabCheck.Probe(h,tab.Element,id,tab.Name,"False");
        Guard(live!=null && live.Parent.Equals(tab.Parent) && live.AutomationId==tab.AutomationId,"CHANGED");
        VisualTarget(h,target);
        Guard(!live.Pattern.Current.IsSelected,"CHANGED");
        controlStage="SELECT_FAILED";
        live.Pattern.Select();
        var after=new TabCheck{Identity=id};
        MapState(h,target,after);
        var result=after.Match;
        Guard(result!=null && result.Selected && result.Name==tab.Name && result.AutomationId==tab.AutomationId &&
            tab.Parent.Equals(result.Parent) && tab.Element.Equals(result.Element) && result.Pattern.Current.IsSelected,"VERIFY_FAILED");
        VisualTarget(h,target);
        return new Json{{"ok",true}};
    }

    static void Annotate(Json result,byte[] pixels,int width,int height) {
        var pin=GCHandle.Alloc(pixels,GCHandleType.Pinned);
        try {
            using(var bitmap=new Bitmap(width,height,width*4,PixelFormat.Format32bppPArgb,pin.AddrOfPinnedObject()))
            using(var g=Graphics.FromImage(bitmap))
                DrawMapLabels(g,(List<Json>)result["controls"]);
        } finally { pin.Free(); }
        AddImage(result,pixels,width,height);
        Guard(result.ContainsKey("png"),"IMAGE_LIMIT");
    }

    static string TreeFailure(string stage,Exception ex) {
        return stage+"_"+(ex is ElementNotAvailableException?"STALE":ex is UnauthorizedAccessException?"ACCESS":ex is COMException?"COM":ex is InvalidOperationException?"INVALID":ex is NullReferenceException?"NULL":ex is ArgumentException?"ARG":ex is NotSupportedException?"UNSUPPORTED":"OTHER");
    }
    static void CheckTaskDocument(Json target,List<TaskNode> nodes,string expected) {
        var sample=new NoteIdentity();
        foreach(var n in nodes) sample.Add(n.Role,n.Id,n.Selected,n.Enabled && !n.Hidden && n.Visible && n.Area);
        Guard(sample.Key(target)==expected,"DOCUMENT_MISMATCH");
    }
    // Separate from Tree, ViewMap.Blank and all action bindings. A stamp identifies
    // an observation for later revalidation; it grants no authority to select.
    sealed class ChoiceScan {
        readonly IntPtr root;
        readonly int pid;
        readonly TreeWalker walker=TreeWalker.RawViewWalker;
        readonly HashSet<string> seen=new HashSet<string>();
        readonly List<Json> groups=new List<Json>();
        readonly BinaryWriter stamp;
        readonly PaintChoice choice;
        ChoiceScan(IntPtr h,int process,BinaryWriter writer,PaintChoice request) {root=h;pid=process;stamp=writer;choice=request;}

        internal static bool Branch(string role) {
            return role=="Pane" || role=="Group" || role=="ToolBar";
        }
        internal static Json Project(string role,List<bool> states,int selected) {
            if((role!="List" && role!="ComboBox") || states.Count==0 || states.Count>64 ||
                states.Count(v=>v)!=1 || states.IndexOf(true)!=selected)return null;
            return new Json{{"role",role},{"selected",states.ToArray()}};
        }
        string Inspect(AutomationElement e,string parent,out string role) {
            var c=e.Current;
            Guard(c.ProcessId==pid && !c.IsPassword && seen.Count<768,"UNSAFE_TREE");
            var id=ViewIdentity(e);
            Guard(!id.EndsWith(":",StringComparison.Ordinal) && id.Length<=800 && seen.Add(id),"AMBIGUOUS_IDENTITY");
            if(parent!=null)Guard(ViewIdentity(walker.GetParent(e))==parent,"UNSAFE_TREE");
            var hwnd=new IntPtr(c.NativeWindowHandle);
            int owner;
            if(hwnd!=IntPtr.Zero)Guard(GetAncestor(hwnd,2)==root && GetWindowThreadProcessId(hwnd,out owner)!=0 && owner==pid,"FOREIGN_ELEMENT");
            role=VisualRole(c.ControlType);
            if(parent==null)Guard(hwnd==root && role=="Window","UNSAFE_TREE");
            if(c.IsOffscreen || !c.IsEnabled || (hwnd!=IntPtr.Zero && !IsWindowVisible(hwnd)))return null;
            Guard(parent==null || (role!="Window" && role!="Menu"),"UNSAFE_TREE");
            if(!Branch(role) && role!="Window" && role!="List" && role!="ComboBox" && role!="ListItem")return null;
            var aid=c.AutomationId;
            CheckLabel(aid);
            if(riskyView.IsMatch(aid) || DeniedPart(aid))return null;
            var r=c.BoundingRectangle;
            return !r.IsEmpty && r.Width>0 && r.Height>0?id:null;
        }
        // A combo may own its items directly or expose one List, never both.
        internal static bool Shape(bool combo,int lists,int direct) {
            return lists==0 ? direct>0 && direct<=64 : combo && lists==1 && direct==0;
        }
        static string Selection(AutomationElement e) {
            object pattern;
            if(!e.TryGetCurrentPattern(SelectionPattern.Pattern,out pattern))return null;
            var selection=((SelectionPattern)pattern).Current;
            if(selection.CanSelectMultiple)return "";
            var current=selection.GetSelection();
            return current!=null && current.Length==1?ViewIdentity(current[0]):"";
        }
        internal static string Resolve(string outer,string inner,bool nested,bool ownedByOuter) {
            if(outer=="" || inner=="" || (inner!=null && outer!=null && inner!=outer))return null;
            return ownedByOuter?outer:nested?inner:null;
        }
        void Options(AutomationElement e,string id,string role,string path) {
            object pattern;
            bool combo=role=="ComboBox";
            if(combo && ((e.TryGetCurrentPattern(ValuePattern.Pattern,out pattern) && !((ValuePattern)pattern).Current.IsReadOnly) ||
                !e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern,out pattern) ||
                ((ExpandCollapsePattern)pattern).Current.ExpandCollapseState!=ExpandCollapseState.Expanded))return;
            string outer=Selection(e),inner=null,owner=null,nested=null;
            AutomationElement list=null;
            var items=new List<AutomationElement>();var ids=new List<string>();
            for(var child=walker.GetFirstChild(e);child!=null;child=walker.GetNextSibling(child)) {
                string kind;var item=Inspect(child,id,out kind);
                if(combo && (kind=="Button" || kind=="Text"))continue;
                if(combo && kind=="List" && item!=null && list==null){list=child;nested=item;continue;}
                if(kind!="ListItem" || item==null || ids.Count>=64)return;
                ids.Add(item);items.Add(child);
            }
            if(!Shape(combo,list==null?0:1,ids.Count))return;
            if(list!=null) {
                inner=Selection(list);
                for(var child=walker.GetFirstChild(list);child!=null;child=walker.GetNextSibling(child)) {
                    string kind;var item=Inspect(child,nested,out kind);
                    if(kind!="ListItem" || item==null || ids.Count>=64)return;
                    ids.Add(item);items.Add(child);
                }
            }
            var states=new List<bool>();
            foreach(var child in items) {
                if(!child.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pattern))return;
                var state=((SelectionItemPattern)pattern).Current;
                var container=state.SelectionContainer;
                if(container==null)return;
                var actual=ViewIdentity(container);
                if((actual!=nested && actual!=id) || (owner!=null && owner!=actual))return;
                owner=actual;states.Add(state.IsSelected);
            }
            var chosen=Resolve(outer,inner,list!=null,owner==id);
            if(String.IsNullOrEmpty(chosen))return;
            var group=Project(role,states,ids.IndexOf(chosen));
            if(group==null)return;
            Guard(groups.Count<16,"UNSAFE_TREE");
            stamp.Write(path);stamp.Write(role);stamp.Write(nested??"");stamp.Write(owner);stamp.Write(ids.Count);
            bool match=choice!=null && ids.Contains(choice.Id);
            foreach(var item in ids)stamp.Write(item);
            if(match) {
                choice.Bind(role,id,ids,states);
                choice.Offset=checked((int)stamp.BaseStream.Position);
                choice.Length=states.Count;
            }
            foreach(bool state in states)stamp.Write(state);
            groups.Add(group);
        }
        void Walk(AutomationElement e,string parent,string path,int depth) {
            Guard(depth<=24,"UNSAFE_TREE");
            string role;var id=Inspect(e,parent,out role);
            if(id==null)return;
            path+="/"+id;
            if(role=="ComboBox" || role=="List")Options(e,id,role,path);
            else if(parent==null || Branch(role))
                for(var child=walker.GetFirstChild(e);child!=null;child=walker.GetNextSibling(child))Walk(child,id,path,depth+1);
        }
        internal static Json Sample(IntPtr h,Json target,PaintChoice choice=null) {
            using(var stream=new MemoryStream())
            using(var w=new BinaryWriter(stream))
            using(var hash=SHA256.Create()) {
                w.Write("choiceEvidence/v2");
                foreach(var key in new[]{"hwnd","pid","start","app","title"})w.Write(Convert.ToString(target[key],CultureInfo.InvariantCulture));
                var scan=new ChoiceScan(h,(int)target["pid"],w,choice);
                scan.Walk(AutomationElement.FromHandle(h),null,"",0);
                w.Flush();
                var bytes=stream.ToArray();
                var digest=Convert.ToBase64String(hash.ComputeHash(bytes));
                if(choice!=null) {
                    Guard(choice.Length>0,"CONTROL_DENIED");
                    // Mask only the bound selection bits, verified separately by Compare.
                    Array.Clear(bytes,choice.Offset,choice.Length);
                    choice.Context=Convert.ToBase64String(hash.ComputeHash(bytes));
                }
                return new Json{{"choiceStamp",digest},{"groups",scan.groups}};
            }
        }
    }
    // Internal adapter only. Never route a visualMap request to a writer.
    sealed class PaintChoice {
        internal readonly string Id;
        readonly Func<string,ViewBinding> find;
        internal string Context,Selected;
        internal int Offset,Length;
        readonly List<ViewBinding> fields=new List<ViewBinding>();
        internal PaintChoice(string id,Func<string,ViewBinding> lookup){Id=id;find=lookup;}
        internal void Bind(string role,string parent,List<string> ids,List<bool> states) {
            Guard(role=="List" && !String.IsNullOrEmpty(parent) && fields.Count==0 && ids.Count==states.Count &&
                ids.Contains(Id) && ids.Distinct().Count()==ids.Count && ChoiceScan.Project(role,states,states.IndexOf(true))!=null,"CONTROL_DENIED");
            var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for(int i=0;i<ids.Count;i++) {
                var b=find(ids[i]);
                Guard(b!=null && b.Public && b.Kind=="tool" && b.Mode=="select" && b.Role=="ListItem" && b.Parent==parent &&
                    ViewKind(ViewApp.Paint,b.Role,b.Name,b.Aid,true)=="tool" && names.Add(b.Name) &&
                    b.State==(states[i]?"on":"off") && (states[i] || b.Goals.ContainsKey("on")),"CONTROL_DENIED");
                if(states[i])Selected=ids[i];
                fields.Add(b);
            }
        }
        internal void Compare(PaintChoice next,bool after) {
            Guard(!String.IsNullOrEmpty(Context) && Context==next.Context && Id==next.Id && Selected!=null && Selected!=Id &&
                next.Selected==(after?Id:Selected) && fields.Count==next.fields.Count &&
                fields.Zip(next.fields,(a,b)=>a.Same(b)).All(x=>x),"CHANGED");
        }
        internal static Json Once(string id,string epoch,Func<uint> input,Func<bool,PaintChoice> sample,Func<Json> dispatch) {
            Guard(!String.IsNullOrEmpty(id) && !String.IsNullOrEmpty(epoch),"INVALID_REQUEST");
            CheckEpoch(epoch,input());
            var before=sample(false);
            Guard(before.Id==id,"CONTROL_DENIED");
            before.Compare(sample(false),false);
            CheckEpoch(epoch,input());
            try {
                var result=dispatch();
                if(!true.Equals(result["ok"]))return result;
                Guard(true.Equals(result["verified"]) && "on".Equals(result["state"]),"CHANGED");
                CheckEpoch(epoch,input());
                before.Compare(sample(true),true);
                CheckEpoch(epoch,input());
                return result;
            } catch(Exception) {
                return new Json{{"ok",false},{"mayHaveExecuted",true},{"retry",false},{"reason","CHOICE_UNCERTAIN"}};
            }
        }
    }
    // The caller must independently authorize this exact target, item, stamps and epoch.
    static Json PaintChoiceOnce(Json target,string id,string stamp,string taskStamp,string choiceStamp,string epoch) {
        Guard(target.Count==5 && String.Equals((string)target["app"],"mspaint",StringComparison.OrdinalIgnoreCase) &&
            new[]{stamp,taskStamp,choiceStamp}.All(s=>s!=null && s.Length==44),"INVALID_REQUEST");
        var h=new IntPtr(long.Parse((string)target["hwnd"],CultureInfo.InvariantCulture));
        Func<bool,PaintChoice> sample=after=>{
            VisualTarget(h,target);
            Guard(TrustedView(h,target)==ViewApp.Paint,"APP_DENIED");
            var views=new ViewMap();
            var map=MapState(h,target,views:views,taskView:true);
            Guard(views.App==ViewApp.Paint,"APP_DENIED");
            if(!after)CheckViewMap(map,stamp,taskStamp);
            var choice=new PaintChoice(id,views.Find);
            var evidence=ChoiceScan.Sample(h,target,choice);
            if(!after)Guard(choiceStamp.Equals(evidence["choiceStamp"]),"CHANGED");
            VisualTarget(h,target);
            Guard(TrustedView(h,target)==ViewApp.Paint,"APP_DENIED");
            return choice;
        };
        return PaintChoice.Once(id,epoch,()=>ViewInput(h),sample,()=>ViewControlCore(new Json{{"target",target},{"identity",id},
            {"stamp",stamp},{"taskStamp",taskStamp},{"inputEpoch",epoch},{"value","on"}},true));
    }
    static Json ChoiceEvidence(IntPtr h,Json target) {
        string app=((string)target["app"]).ToLowerInvariant();
        Guard(app=="mspaint" || app=="notepad","APP_DENIED");
        VisualTarget(h,target);
        var trusted=TrustedView(h,target);
        Guard(trusted==(app=="mspaint"?ViewApp.Paint:ViewApp.Note),"APP_DENIED");
        controlStage="UNSAFE_TREE";
        var first=ChoiceScan.Sample(h,target);
        var second=ChoiceScan.Sample(h,target);
        Guard(first["choiceStamp"].Equals(second["choiceStamp"]),"CHANGED");
        VisualTarget(h,target);
        Guard(TrustedView(h,target)==trusted,"APP_DENIED");
        return second;
    }
    static Json VisualMap(Json request) {
        controlStage="INVALID_REQUEST";
        var target=(Json)request["target"];
        bool image=(bool)request["image"];
        bool task=request.ContainsKey("taskView");
        Guard(!task || true.Equals(request["taskView"]),"INVALID_REQUEST");
        string key=RequestedDocumentKey(request,task && String.Equals((string)target["app"],"Notepad",StringComparison.OrdinalIgnoreCase));
        var h=new IntPtr(long.Parse((string)target["hwnd"],CultureInfo.InvariantCulture));
        if(request.ContainsKey("choiceEvidence")) {
            Guard(request.Count==3 && !image && true.Equals(request["choiceEvidence"]),"INVALID_REQUEST");
            return ChoiceEvidence(h,target);
        }
        if(request.ContainsKey("awaitView")) {
            Guard(true.Equals(request["awaitView"]) && !image,"INVALID_REQUEST");
            VisualTarget(h,target);
            int ready=0;
            for(int i=0;i<96 && ready<3;i++) {
                System.Threading.Thread.Sleep(125);
                ready=GetForegroundWindow()==h?ready+1:0;
            }
            Guard(ready==3,"FOCUS_TIMEOUT");
        }
        string epoch=task?InputEpoch(ViewInput(h)):null;
        Action<List<TaskNode>> check=null;
        if(key!=null) {
            VisualTarget(h,target);
            Guard(ObserveDocument(h,target)==key,"DOCUMENT_MISMATCH");
            CheckEpoch(epoch,ViewInput(h));
            // Check the exact nodes used for taskStamp, including any capture recheck.
            check=nodes=>CheckTaskDocument(target,nodes,key);
        }
        var result=MapState(h,target,taskView:task,trace:check);
        if(task) CheckEpoch(epoch,ViewInput(h));
        if(image) {
            controlStage="CAPTURE";
            int width,height;
            var pixels=Host.Capture(h,out width,out height);
            Guard(width==(int)result["width"] && height==(int)result["height"],"MAPPING");
            if(task) CheckEpoch(epoch,ViewInput(h));
            var after=MapState(h,target,taskView:task,trace:check);
            Guard(result["stamp"].Equals(after["stamp"]),"CAPTURE_CHANGED");
            if(task) Guard(result["taskStamp"].Equals(after["taskStamp"]),"CAPTURE_CHANGED");
            controlStage="ANNOTATION";
            Annotate(result,pixels,width,height);
            VisualTarget(h,target);
        }
        if(task) {
            CheckEpoch(epoch,ViewInput(h));
            result["inputEpoch"]=epoch;
        }
        return result;
    }
}
