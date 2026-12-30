// Developer-only entry point. Never included in the shipped host.
using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Linq;
using System.Windows.Forms;
using System.Windows.Automation;
using Json=System.Collections.Generic.Dictionary<string,object>;
static partial class ReadOnly {
    [MTAThread]
    static void Main(string[] args) {
        if(args.Length!=1)return;
        bool zoom=args[0]=="Paint-zoom",patterns=args[0]=="Paint-patterns" || zoom,paint=patterns || args[0]=="Paint-watch";
        bool a2=args[0]=="Note-A2",d1=args[0]=="Note-D1";
        if(!d1 && !a2 && !paint && args[0]!="C1" && args[0]!="E" && args[0]!="C1-watch" && args[0]!="P211")return;
        bool pair=args[0]=="P211";
        bool watch=args[0]=="C1-watch",note=args[0]!="E";
        using(var self=Process.GetCurrentProcess())permission=Permission(self.Handle);
        string label=note?"空白记事本":"无敏感信息的空文件夹";
        if(zoom && MessageBox.Show("只读比较空白画图的缩放变化。请先选中铅笔，缩放 100%。第一声后悬停铅笔，第二声后手动改为 101%。不截图、不自动操作。","fix7",MessageBoxButtons.OKCancel)!=DialogResult.OK)return;
        if(!zoom && MessageBox.Show(a2?"选择新建的纯文本空白记事本，只读比较手动首次加粗前后的控件状态，不截图、不输入、不点击。":patterns?"选择空白画图窗口。仅多次只读采样铅笔悬停提示的 UIA 模式，不截图、不点击、不输出提示内容。":paint?"选择空白画图窗口，缩放100%，铅笔未选中。仅多次只读核验手动选择铅笔前后变化，不截图、不点击、不绘图。":pair?"请选择新空白记事本，加粗和斜体均关闭。按两次独立提示分别手动开启加粗、斜体。探针只读核验，不截图、不输入、不点击。":
            d1?"仅只读观察所选空白记事本：静止、平移、切回前台、手动关闭加粗。仅在第四阶段按提示单击一次 B。探针不截图、不输入、不点击。":watch?"选择新空白记事本后读取初始状态，等待手动加粗（最多20秒），多次只读核验。不截图、不输入、不点击。":"选择窗口并确认后读取一次控件树，不截图、不执行操作。","本地诊断",MessageBoxButtons.OKCancel,MessageBoxIcon.Information,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return;
        string result;
        try {
            var expected=paint?"mspaint":note?"Notepad":"explorer";
            controlStage="LIST_FAILED";
            var matches=new System.Collections.Generic.List<Json>();
            EnumWindows(delegate(IntPtr hwnd,IntPtr data){
                var cls=new System.Text.StringBuilder(256);
                if(GetClassName(hwnd,cls,256)==0 || (paint?!new[]{"MSPaintApp","WinUIDesktopWin32WindowClass","Microsoft.UI.Xaml.Window"}.Contains(cls.ToString()):cls.ToString()!=(note?"Notepad":"CabinetWClass")))return true;
                var candidate=Identify(hwnd);
                if(candidate!=null && String.Equals((string)candidate["app"],expected,StringComparison.OrdinalIgnoreCase))matches.Add(candidate);
                return true;
            },IntPtr.Zero);
            Guard(matches.Count>0,"NO_VISIBLE_TARGET");
            Json t;
            using(var dialog=new Form{Text="fix3：请选择"+label,Width=680,Height=310,StartPosition=FormStartPosition.CenterScreen,TopMost=true}){
                var list=new ListBox{Dock=DockStyle.Fill,HorizontalScrollbar=true};
                var approve=new Button{Text="允许只读诊断选中窗口一次",Dock=DockStyle.Bottom,Height=40,Enabled=false,DialogResult=DialogResult.OK};
                if(watch){dialog.Text="fix4：请选择新空白记事本";approve.Text="允许只读观察加粗前后状态";}
                if(pair){dialog.Text="P211：请选择新空白记事本";approve.Text="允许只读核验两步格式变化和正文空白状态";}
                if(a2){dialog.Text="A2：请选择纯文本空白记事本";approve.Text="允许多次只读比较首次加粗前后的控件状态";}
                if(paint){dialog.Text="P211-fix1：请选择空白画图";approve.Text="允许只读比较手动选择铅笔前后的控件状态";}
                if(patterns){dialog.Text="P211-fix6：请选择空白画图";approve.Text="允许只读采样悬停提示的 UIA 模式";}
                if(zoom){dialog.Text="P211-fix7：请选择空白画图";approve.Text="允许只读比较悬停与手动缩放前后的控件状态";}
                if(d1){dialog.Text="D1：选择原空白记事本，确认后切回该窗口";approve.Text="允许只读比较静止、平移、切回及手动关闭加粗四个阶段";}
                foreach(var entry in matches)list.Items.Add((a2||d1?"窗口 "+(list.Items.Count+1)+"  ":"")+entry["title"]+"  [PID "+entry["pid"]+"]");
                list.SelectedIndexChanged+=delegate{approve.Enabled=list.SelectedIndex>=0;};
                dialog.Controls.Add(list);dialog.Controls.Add(approve);
                if(dialog.ShowDialog()!=DialogResult.OK || list.SelectedIndex<0)return;
                t=matches[list.SelectedIndex];
            }
            var h=new IntPtr(long.Parse((string)t["hwnd"]));
            VisualTarget(h,t);
            if(patterns)result=WatchPatterns(h,t,zoom);
            else if(paint)result=WatchPaint(h,t);
            else if(d1)result=WatchD1(h,t,matches.IndexOf(t)+1);
            else if(a2)result=WatchA2(h,t,matches.IndexOf(t)+1);
            else if(pair)result=WatchPair(h,t);
            else if(watch)result=WatchBold(h,t);
            else if(note){
                string why;var app=TrustedView(h,t,out why);
                Guard(app==ViewApp.Note || why.StartsWith("VIEW_TITLE_"),why);
                var map=MapState(h,t);
                result=app==ViewApp.Note?"TARGET_OK":why;
                if(why=="VIEW_TITLE_OTHER") {
                    string caption=(string)t["title"];
                    result+=" untitled="+(caption.Contains("无标题") || caption.Contains("Untitled"))+" product="+(caption.Contains("记事本") || caption.Contains("Notepad"))+" modified="+caption.Contains("*");
                }
                foreach(Json c in (System.Collections.IEnumerable)map["controls"]){
                    if(c.ContainsKey("viewReason"))result+=" "+c["viewReason"];
                    else if(Array.IndexOf((string[])c["capabilities"],"view")>=0)result+=" VIEW_READY";
                }
            }else{
                int unknown=0,count=0;
                var map=MapState(h,t,diagnostic:n=>unknown=n);
                foreach(Json c in (System.Collections.IEnumerable)map["controls"]) {
                    var caps=(string[])c["capabilities"];
                    Guard(caps.Length==1 && caps[0]=="inspect","NOT_READ_ONLY");count++;
                }
                Guard(count>0,"EMPTY_MAP");
                result="MAP_OK unknown="+unknown+" inspectOnly="+count;
            }
            Verify(h,t);
        }catch(Exception ex){result=controlStage+" "+ex.HResult.ToString("X8");}
        Console.WriteLine(args[0]+": "+result);
    }
    sealed class PaintSnapshot {
        internal List<TaskNode> Nodes;
        internal ViewMap Views=new ViewMap();
        internal Json Map;
        internal string Pencil,Zoom;
        internal PaintSnapshot(IntPtr h,Json t,bool note=false) {
            Map=MapState(h,t,views:Views,taskView:true,trace:ns=>Nodes=ns);
            if(note){Guard(Views.App==ViewApp.Note && Views.Blank(),"NOT_BLANK_NOTE");return;}
            Guard(Views.App==ViewApp.Paint,"NOT_PAINT");
            foreach(var n in Nodes){
                var b=Views.TaskField(n.Id);if(b==null)continue;
                if(b.Kind=="tool" && (b.Name=="铅笔" || b.Name=="Pencil")) Pencil=n.Id;
                if(b.Kind=="zoom") Zoom=n.Id;
            }
        }
        internal void Compare(PaintSnapshot next,string stage,string prefix="Paint-watch"){
            var a=Nodes.ToDictionary(n=>n.Id);var b=next.Nodes.ToDictionary(n=>n.Id);
            var counts=new SortedDictionary<string,int>();
            foreach(var id in a.Keys.Union(b.Keys)){
                TaskNode x,y;a.TryGetValue(id,out x);b.TryGetValue(id,out y);var n=x??y;
                var label=new[]{"画笔","大小","不透明度","铅笔","缩放","撤消","四角星","五角星"}.Contains(n.Name)?n.Name:"";
                if(n.Role=="Text" || n.Role=="Group") {
                    var owner=(x??y).Parent;
                    TaskNode p;
                    if((x==null?b:a).TryGetValue(owner,out p))label="@"+p.Role;
                    if(n.InStatus)label+="-status";
                    if(n.Role=="Text" && System.Text.RegularExpressions.Regex.IsMatch(n.Name??"",@"^\s*\d+(?:[.,]\d+)?\s*(px|像素|%)?\s*$"))label+="-numeric";
                    if(n.Role=="Group" && x!=null && y!=null && x.Name!=y.Name) {
                        var oldTool=(x.Name??"").Contains("画笔") || (x.Name??"").Contains("Brush");
                        var newTool=(y.Name??"").Contains("铅笔") || (y.Name??"").Contains("Pencil");
                        if(oldTool && newTool)label+="-brushToPencil";
                    }
                }
                Action<string> add=field=>{var k=n.Role+label+"."+field;if(!counts.ContainsKey(k))counts[k]=0;counts[k]++;};
                if(x==null || y==null){add(x==null?"added":"removed");continue;}
                if(x.Parent!=y.Parent)add("parent");if(x.Name!=y.Name)add("name");if(x.Aid!=y.Aid)add("aid");
                if(x.Role!=y.Role)add("role");if(x.Hidden!=y.Hidden||x.Visible!=y.Visible||x.Area!=y.Area)add("visibility");
                if(x.Enabled!=y.Enabled)add("enabled");if(x.Toggle!=y.Toggle)add("toggle");if(x.Selected!=y.Selected)add("selection");
                if(x.Expand!=y.Expand)add("expand");if(x.Range!=y.Range)add("range");
                if(x.Passive!=y.Passive)add("passive");if(x.HoverVerified!=y.HoverVerified)add("hover");
                if(x.Name=="100%" && y.Name=="101%")add("percent");
                if((Views.TaskField(id)==null)!=(next.Views.TaskField(id)==null))add("binding");
            }
            Console.WriteLine(prefix+": "+stage+" taskSame="+Map["taskStamp"].Equals(next.Map["taskStamp"])+" stableSame="+Map["stableStamp"].Equals(next.Map["stableStamp"])+" orderSame="+Nodes.Select(n=>n.Id).SequenceEqual(next.Nodes.Select(n=>n.Id))+" "+String.Join(",",counts.Select(p=>p.Key+"="+p.Value)));
        }
    }
    [System.Runtime.InteropServices.DllImport("user32.dll",EntryPoint="GetPhysicalCursorPos")]
    static extern bool ProbePhysicalCursor(out System.Drawing.Point point);
    static uint PatternInput(IntPtr h,string phase,uint? expected=null){
        bool held;uint now;
        try {now=ProbeInput(h,out held);}
        catch(InvalidOperationException){controlStage+="_"+phase;throw;}
        Guard(!held,"PROBE_KEY_HELD_"+phase);
        Guard(!expected.HasValue || expected.Value==now,"PROBE_NEW_INPUT_"+phase);
        return now;
    }
    static string WatchZoom(IntPtr h,Json t,PaintSnapshot start,PaintSnapshot hover){
        start.Compare(hover,"hover","Paint-zoom");
        Guard(hover.Zoom==start.Zoom && hover.Views.Find(hover.Zoom).State=="100" && hover.Views.Find(hover.Pencil).State=="on","START_CHANGED");
        Console.WriteLine("Paint-zoom: SET_101");System.Media.SystemSounds.Exclamation.Play();
        var watch=Stopwatch.StartNew();var slider=hover.Views.Find(hover.Zoom).Node;
        uint epoch=0;long last=0;bool ready=false;
        while(watch.ElapsedMilliseconds<30000){
            System.Threading.Thread.Sleep(125);bool held;uint current=ProbeInput(h,out held);
            if(held || current!=epoch){epoch=current;last=watch.ElapsedMilliseconds;continue;}
            if(watch.ElapsedMilliseconds-last<1200)continue;
            if(((RangeValuePattern)slider.GetCurrentPattern(RangeValuePattern.Pattern)).Current.Value==101){ready=true;break;}
        }
        Guard(ready,"WAIT_101_TIMEOUT");PaintSnapshot previous=null;
        for(int i=1;i<=4;i++){
            PatternInput(h,"ZOOM_BEFORE",epoch);var next=new PaintSnapshot(h,t);PatternInput(h,"ZOOM_AFTER",epoch);
            Guard(next.Zoom==start.Zoom && next.Pencil==start.Pencil,"TARGET_CHANGED");
            Guard(next.Views.Find(next.Zoom).State=="101" && next.Views.Find(next.Pencil).State=="on","STATE_CHANGED");
            start.Compare(next,"baseline_to_101_"+i,"Paint-zoom");hover.Compare(next,"hover_to_101_"+i,"Paint-zoom");
            if(previous!=null){
                previous.Compare(next,"settled","Paint-zoom");
                if(previous.Map["taskStamp"].Equals(next.Map["taskStamp"]) && previous.Map["stableStamp"].Equals(next.Map["stableStamp"]))return "PENCIL_ON ZOOM_101_STABLE";
            }
            previous=next;
        }
        return "ZOOM_UNSTABLE";
    }
    static string WatchPatterns(IntPtr h,Json t,bool zoom){
        if(MessageBox.Show(zoom?"切回画图，鼠标停在标题栏。第一声后悬停铅笔，第二声后手动将缩放改为 101%，鼠标移回标题栏，静止 6 秒。":"切回画图，先把鼠标停在标题栏。听到提示音后移到铅笔图标，悬停 15 秒，不要点击。","只读采样",MessageBoxButtons.OKCancel)!=DialogResult.OK)return "CANCELLED";
        for(int i=0;i<200 && GetForegroundWindow()!=h;i++)System.Threading.Thread.Sleep(100);
        Guard(GetForegroundWindow()==h,"FOCUS_TIMEOUT");
        var settle=Stopwatch.StartNew();long quiet=0;uint lastInput=0;
        while(true){
            bool held;uint now=ProbeInput(h,out held);
            if(held || now!=lastInput)quiet=settle.ElapsedMilliseconds;
            lastInput=now;
            if(settle.ElapsedMilliseconds-quiet>=1000)break;
            Guard(settle.ElapsedMilliseconds<8000,"BASELINE_NOT_IDLE");
            System.Threading.Thread.Sleep(100);
        }
        PaintSnapshot start=null;
        for(int pass=1;pass<=6;pass++){
            PatternInput(h,"BASELINE_BEFORE");
            try {start=new PaintSnapshot(h,t);}catch(InvalidOperationException){
                if(controlStage!="PAINT_TEXT_REFRESH" || pass==6)throw;
                continue;
            }
            PatternInput(h,"BASELINE_AFTER");
            int tips=start.Nodes.Count(n=>n.Role=="ToolTip");
            Console.WriteLine("Paint-patterns: baseline="+pass+" pencilBound="+(start.Pencil!=null)+" tips="+tips);
            if(start.Pencil!=null && tips==0)break;
            if(pass==6)return start.Pencil==null?"PENCIL_NOT_BOUND":"BASELINE_TOOLTIP_PRESENT";
            System.Threading.Thread.Sleep(400);
        }
        var ids=new HashSet<string>(start.Nodes.Select(n=>n.Id));
        if(zoom)Guard(start.Zoom!=null && start.Views.Find(start.Zoom).State=="100" && start.Views.Find(start.Pencil).State=="on","NEED_PENCIL_ON_ZOOM_100");
        PatternInput(h,"READY");Console.WriteLine("Paint-patterns: READY");System.Media.SystemSounds.Asterisk.Play();
        var clock=Stopwatch.StartNew();bool seen=false;
        while(clock.ElapsedMilliseconds<15000){
            System.Threading.Thread.Sleep(250);PatternInput(h,"HOVER_BEFORE");
            PaintSnapshot shot;
            try {shot=new PaintSnapshot(h,t);}catch(InvalidOperationException){if(controlStage=="PAINT_TEXT_REFRESH")continue;throw;}
            PatternInput(h,"HOVER_AFTER");Guard(shot.Pencil==start.Pencil,"PENCIL_CHANGED");
            var pencil=shot.Nodes.Single(n=>n.Id==start.Pencil);
            System.Drawing.Point point;Guard(ProbePhysicalCursor(out point),"CURSOR_UNAVAILABLE");
            if(!pencil.Source.Current.BoundingRectangle.Contains(point.X,point.Y))continue;
            var added=shot.Nodes.Where(n=>!ids.Contains(n.Id)).ToArray();
            if(!added.Any(n=>n.Role=="ToolTip"))continue;
            seen=true;
            if(!HoverChain(added) || !ids.Contains(added[0].Parent))return "CHAIN_MISMATCH";
            var lines=new List<string>();controlStage="PATTERN_READ_FAILED";
            bool candidate=true;
            foreach(var n in added){
                var ps=n.Source.GetSupportedPatterns();var gate=TipCheck(n,ps);
                Guard(gate!="OWNER" && !n.Source.Current.IsPassword,"OWNER_DENIED");
                candidate &= HoverModes(n.Role,ps.Select(p=>p.Id).ToArray()) && (n.Role=="Pane"?gate=="WAIT":gate=="PATTERN") && !n.InStatus && n.Toggle=="" && n.Selected=="" && n.Expand=="" && n.Range=="";
                var names=ps.Select(p=>p.Id+":"+p.ProgrammaticName).ToArray();
                lines.Add("Paint-patterns: "+n.Role+" gate="+gate+" patterns="+(names.Length==0?"none":String.Join(",",names)));
            }
            PatternInput(h,"PROFILE");Verify(h,t);foreach(var line in lines)Console.WriteLine(line);
            if(!candidate)return "PROFILE_REJECTED";
            Console.WriteLine("Paint-patterns: PROFILE_MATCH");
            var baseline=start.Nodes.ToArray();
            var initial=HoverCompare(baseline,shot.Nodes.Where(n=>ids.Contains(n.Id)).ToArray());
            if(initial!="MATCH")return "BASE_"+initial;
            if(zoom)return WatchZoom(h,t,start,shot);
            var timer=Stopwatch.StartNew();int stable=0;
            uint epoch=PatternInput(h,"OBSERVE");
            while(timer.ElapsedMilliseconds<12000){
                System.Threading.Thread.Sleep(125);PatternInput(h,"OBSERVE_BEFORE",epoch);
                var next=new PaintSnapshot(h,t);PatternInput(h,"OBSERVE_AFTER",epoch);
                Guard(next.Pencil==start.Pencil && next.Zoom==start.Zoom,"TARGET_CHANGED");
                Guard(ProbePhysicalCursor(out point) && next.Nodes.Single(n=>n.Id==start.Pencil).Source.Current.BoundingRectangle.Contains(point.X,point.Y),"HOVER_LOST");
                var chain=next.Nodes.Where(n=>!ids.Contains(n.Id)).ToArray();
                if(chain.Length==0)return "TIP_GONE stable="+stable;
                if(!HoverChain(chain))return "CHAIN_MISMATCH";
                var diff=HoverCompare(added,chain);
                if(diff!="MATCH")return "CHAIN_"+diff;
                foreach(var n in chain){
                    var ps=n.Source.GetSupportedPatterns();var gate=TipCheck(n,ps);
                    if(!HoverModes(n.Role,ps.Select(p=>p.Id).ToArray()) || gate!=(n.Role=="Pane"?"WAIT":"PATTERN"))return "PROFILE_CHANGED";
                }
                diff=HoverCompare(baseline,next.Nodes.Where(n=>ids.Contains(n.Id)).ToArray());
                Verify(h,t);PatternInput(h,"PROFILE_AFTER",epoch);
                if(diff!="MATCH")return "BASE_"+diff;
                Console.WriteLine("Paint-patterns: ms="+timer.ElapsedMilliseconds+" chain=MATCH base=MATCH stable="+(++stable));
                if(stable==5)return "HOVER_BASE_STABLE";
            }
            return "HOVER_TIMEOUT stable="+stable;
        }
        return seen?"CHAIN_MISMATCH":"NO_PENCIL_TOOLTIP";
    }
    static string WatchPaint(IntPtr h,Json t){
        var start=new PaintSnapshot(h,t);
        Guard(start.Pencil!=null && start.Zoom!=null,"MISSING_TARGET");
        Guard(start.Views.Find(start.Pencil).State=="off","ALREADY_ON");
        Guard(start.Views.Find(start.Zoom).State=="100","NOT_100");
        if(MessageBox.Show("确定后用 Alt+Tab 切回画图，等待约 5 秒。仅在铅笔未选中时手动选择一次，勿点击画布。若已选中，不要再次点击。","等待画图进入前台",MessageBoxButtons.OKCancel)!=DialogResult.OK)return "CANCELLED";
        for(int i=0;i<200 && GetForegroundWindow()!=h;i++)System.Threading.Thread.Sleep(100);
        Guard(GetForegroundWindow()==h,"FOCUS_TIMEOUT");System.Threading.Thread.Sleep(700);
        var prior=new PaintSnapshot(h,t);start.Compare(prior,"focus");
        Guard(prior.Pencil==start.Pencil,"PENCIL_ID_CHANGED");
        Guard(prior.Zoom==start.Zoom,"ZOOM_ID_CHANGED");
        Guard(prior.Views.Find(prior.Zoom).State=="100","ZOOM_CHANGED");
        Guard(start.Views.Find(start.Pencil).Same(prior.Views.Find(prior.Pencil)),"PENCIL_BINDING_CHANGED");
        if(prior.Views.Find(prior.Pencil).State=="on"){
            Console.WriteLine("Paint-watch: EARLY_ON (combined focus + tool changes)");
            prior=start;
        } else {
            Console.WriteLine("Paint-watch: READY");System.Media.SystemSounds.Asterisk.Play();
        }
        var input=WaitManualOn(h,prior.Views.Find(prior.Pencil),"WAIT_PENCIL",1000);
        PaintSnapshot previous=null;
        for(int i=0;i<5;i++){
            System.Threading.Thread.Sleep(125);
            CheckPaintInput(h,input,i+1,"BEFORE");
            PaintSnapshot after;
            try {after=new PaintSnapshot(h,t);}
            catch(InvalidOperationException){
                if(controlStage!="PAINT_TEXT_REFRESH" || i>=3)throw;
                Console.WriteLine("Paint-watch: transient text; discarding sample");
                previous=null;continue;
            }
            CheckPaintInput(h,input,i+1,"AFTER");
            prior.Compare(after,"pencil"+(i+1));if(previous!=null)previous.Compare(after,"settled");
            Console.WriteLine("Paint-watch: deltaAccepted="+PencilDelta(prior.Nodes,after.Nodes,prior.Pencil));
            Guard(prior.Pencil==after.Pencil && prior.Zoom==after.Zoom,"TARGET_CHANGED");
            Guard(prior.Views.Find(prior.Pencil).Same(after.Views.Find(after.Pencil)),"READ_IDENTITY");
            Guard(after.Views.Find(after.Pencil).State=="on" && after.Views.Find(after.Zoom).State=="100","STATE_MISMATCH");
            if(previous!=null && previous.Map["stableStamp"].Equals(after.Map["stableStamp"]) && previous.Map["taskStamp"].Equals(after.Map["taskStamp"]))return "PENCIL_ON ZOOM_100";
            previous=after;
        }
        return "READ_UNSTABLE";
    }
    static void CheckPaintInput(IntPtr h,uint expected,int sample,string phase) {
        bool held;uint actual=ProbeInput(h,out held);
        string suffix="_"+sample+"_"+phase;
        Guard(!held,"PROBE_KEY_HELD"+suffix);
        Guard(actual==expected,"PROBE_NEW_INPUT"+suffix);
    }
    static uint ProbeInput(IntPtr h,out bool held) {
        Guard(GetForegroundWindow()==h,"PROBE_FOCUS_LOST");
        Guard(IsWindowEnabled(h),"PROBE_DISABLED");
        var input=new LastInput{size=8};
        Guard(GetLastInputInfo(ref input),"PROBE_INPUT_UNAVAILABLE");
        held=false;
        foreach(int key in new[]{1,2,4,5,6,16,17,18,27,91,92})held|=GetAsyncKeyState(key)<0;
        return input.time;
    }
    static string A2Glyph(string value){
        if(value=="\uE70D")return "CHEVRON_DOWN";
        if(value=="\uE96E")return "CHEVRON_DOWN_SMALL";
        if(value=="\uE972")return "CHEVRON_DOWN_MED";
        if(value=="\uEDD6")return "CHEVRON_DOWN_ALT";
        if(value!=null && value.Length==1 && char.GetUnicodeCategory(value[0])==System.Globalization.UnicodeCategory.PrivateUse)return "OTHER_PRIVATE_USE";
        return "OTHER";
    }
    static string A2Label(PaintSnapshot snapshot,string stage){
        foreach(var item in snapshot.Nodes.Where(p=>p.Name=="纯文本" || p.Name=="已编排格式")){
            var owner=snapshot.Nodes.FirstOrDefault(p=>p.Id==item.Parent);
            Console.WriteLine("Note-A2: candidate="+(item.Name=="纯文本"?"plain":"rich")+" role="+item.Role+" parent="+(owner==null?"none":owner.Role)+" parentVisible="+(owner!=null && owner.Visible)+" visible="+item.Visible+" area="+item.Area+" hidden="+item.Hidden+" enabled="+item.Enabled+" sibling="+snapshot.Nodes.Any(p=>p.Parent==item.Parent && p.Name=="0 个字符"));
        }
        var labels=snapshot.Nodes.Where(n=>n.Visible && n.Area && !n.Hidden &&
            ((n.Role=="Text" && n.Name=="纯文本") || (n.Role=="Button" && n.Name=="已编排格式"))).ToArray();
        Console.WriteLine("Note-A2: "+stage+" labels="+labels.Length+" recognized="+(snapshot.Views.FormatStatus??"none")+" verifiedBlank="+snapshot.Views.VerifiedBlank);
        foreach(var n in labels){
            var parent=snapshot.Nodes.FirstOrDefault(p=>p.Id==n.Parent);
            bool sibling=snapshot.Nodes.Any(p=>p.Parent==n.Parent && p.Role=="Text" && p.Name=="0 个字符" && p.Visible && p.Area && !p.Hidden);
            Console.WriteLine("Note-A2: zeroCountSibling="+sibling);
            var counts=snapshot.Nodes.Where(p=>p.Name=="0 个字符").ToArray();
            Console.WriteLine("Note-A2: paneVisible="+(parent!=null && parent.Visible)+" paneArea="+(parent!=null && parent.Area)+" paneHidden="+(parent!=null && parent.Hidden)+" paneEnabled="+(parent!=null && parent.Enabled)+" countUnique="+(counts.Length==1)+" countEligible="+(counts.Length==1 && counts[0].VisibleWithoutState())+" labelUnique="+(snapshot.Nodes.Count(p=>p.Name=="纯文本" || p.Name=="已编排格式")==1));
            Console.WriteLine("Note-A2: label="+n.Name+" role="+n.Role+" parent="+(parent==null?"none":parent.Role)+" inStatus="+n.InStatus+" enabled="+n.Enabled+" noState="+(n.Toggle=="" && n.Selected=="" && n.Expand=="" && n.Range==""));
        }
        Guard(labels.Length==1,"FORMAT_LABEL_NOT_UNIQUE");return labels[0].Name;
    }
    sealed class A2Banner:Form {
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams {get{var p=base.CreateParams;p.ExStyle|=0x08000000|0x80;return p;}}
        readonly Label line=new Label{Dock=DockStyle.Fill};
        readonly string prefix;
        internal A2Banner(int number,string scenario="A2"){
            prefix=scenario+" 窗口 "+number+"  |  ";FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;TopMost=true;
            StartPosition=FormStartPosition.Manual;Left=12;Top=12;Width=520;Height=48;Controls.Add(line);
        }
        internal void Hint(string text){line.Text=prefix+text;if(!Visible)Show();Refresh();}
    }
    static Bounds D1Bounds(IntPtr h){
        var saved=MapNative.SetThreadDpiAwarenessContext(new IntPtr(-4));
        Guard(saved!=IntPtr.Zero,"D1_DPI_CONTEXT");
        try{Bounds b;Guard(GetWindowRect(h,out b),"D1_BOUNDS");return b;}
        finally{Guard(MapNative.SetThreadDpiAwarenessContext(saved)!=IntPtr.Zero,"D1_DPI_RESTORE");}
    }
    static string D1Field(PaintSnapshot a,PaintSnapshot b){
        if(a.Map["taskStamp"].Equals(b.Map["taskStamp"]))return "MATCH";
        return NoteDifference(a.Views,a.Nodes,b.Views,b.Nodes);
    }
    static string WatchD1(IntPtr h,Json t,int number){
        using(var banner=new A2Banner(number,"D1")){
            var timer=Stopwatch.StartNew();var total=Stopwatch.StartNew();
            Action tick=delegate{Application.DoEvents();Guard(timer.ElapsedMilliseconds<20000 && total.ElapsedMilliseconds<80000,"D1_TIMEOUT");System.Threading.Thread.Sleep(40);};
            banner.Hint("切回原记事本，请勿移动或更改格式");
            while(GetForegroundWindow()!=h)tick();
            Bounds origin=default(Bounds),expected=default(Bounds);uint dpi=0;
            PaintSnapshot previous=null,first=null;
            string[] formatIds=null;
            foreach(string stage in new[]{"idle","move","refocus","boldOff"}){
                timer.Restart();
                bool closing=stage=="boldOff";
                var before=previous;var clock=new Stopwatch();
                bool held;uint epoch;
                if(closing){
                    Guard(first.Map["stableStamp"].Equals(before.Map["stableStamp"]) && first.Map["taskStamp"].Equals(before.Map["taskStamp"]),"D1_PRE_DRIFT");
                    Verify(h,t);PatternInput(h,"D1_READY");
                    var button=before.Views.Find(formatIds[0]).Node;
                    var toggle=(TogglePattern)button.GetCurrentPattern(TogglePattern.Pattern);
                    Guard(toggle.Current.ToggleState==ToggleState.On,"D1_NEED_BOLD_ON");
                    banner.Hint("第 4 阶段：请单击一次 B 关闭加粗，松开后停住鼠标");
                    do{tick();Guard(GetForegroundWindow()==h && expected.Equals(D1Bounds(h)) && GetDpiForWindow(h)==dpi,"D1_CLICK_CONTEXT");}
                    while(toggle.Current.ToggleState!=ToggleState.Off || GetAsyncKeyState(1)<0);
                    clock.Start();epoch=ProbeInput(h,out held);Guard(!held,"D1_HELD");
                    banner.Hint("已检测到关闭加粗，请勿再次点击，保持静止");
                }else{
                if(stage=="move"){
                    banner.Hint("请拖动标题栏水平移动约 200 像素，松开后停住");
                    do{tick();Guard(GetForegroundWindow()==h,"D1_FOCUS");expected=D1Bounds(h);}
                    while(Math.Abs(expected.left-origin.left)<60 || GetAsyncKeyState(1)<0);
                }else if(stage=="refocus"){
                    banner.Hint("第 3 阶段：请用 Alt+Tab 切走，松开按键，等待提示变化");
                    while(GetForegroundWindow()==h){Guard(timer.ElapsedMilliseconds<19500,"D1_WAIT_LEAVE");tick();}
                    Console.WriteLine("Note-D1: focus=left");
                    banner.Hint("已检测到切走。请用 Alt+Tab 切回原记事本，松开按键");
                    while(GetForegroundWindow()!=h){Guard(timer.ElapsedMilliseconds<19500,"D1_WAIT_RETURN");tick();}
                    Console.WriteLine("Note-D1: focus=returned");
                }
                banner.Hint("请松开按键，保持键鼠静止，等待下一条提示");
                epoch=ProbeInput(h,out held);var idle=Stopwatch.StartNew();
                var priorBox=D1Bounds(h);var priorDpi=GetDpiForWindow(h);
                do{tick();var input=ProbeInput(h,out held);var rect=D1Bounds(h);var scale=GetDpiForWindow(h);
                    if(held || epoch!=input || !rect.Equals(priorBox) || scale!=priorDpi)idle.Restart();
                    epoch=input;priorBox=rect;priorDpi=scale;
                }while(idle.ElapsedMilliseconds<(stage=="idle"?2000:900));
                if(stage=="idle"){origin=expected=priorBox;dpi=priorDpi;}
                }
                var box=D1Bounds(h);
                Console.WriteLine("Note-D1: stage="+stage+" dx="+(box.left-origin.left)+" dy="+(box.top-origin.top)+" width="+(box.right-box.left)+" height="+(box.bottom-box.top)+" dpi="+GetDpiForWindow(h));
                Guard(dpi>0 && GetDpiForWindow(h)==dpi,"D1_DPI");
                Guard(box.right-box.left==origin.right-origin.left && box.bottom-box.top==origin.bottom-origin.top,"D1_SIZE");
                Guard(box.Equals(expected),"D1_POSITION");
                int samples=closing?6:3;
                for(int i=1;i<=samples;i++){
                    banner.Hint("正在只读采样 "+stage+" "+i+"/"+samples+"，请勿操作");
                    if(!closing || i>1)tick();PatternInput(h,"D1_BEFORE",epoch);Verify(h,t);
                    long startMs=clock.ElapsedMilliseconds;
                    var shot=new PaintSnapshot(h,t,true);
                    Verify(h,t);PatternInput(h,"D1_AFTER",epoch);
                    Guard(GetDpiForWindow(h)==dpi,"D1_SAMPLE_DPI");
                    Guard(box.Equals(D1Bounds(h)),"D1_SAMPLE_BOUNDS");
                    if(first==null)first=shot;
                    if(formatIds==null){
                        formatIds=new[]{"加粗(Ctrl+B)","斜体(Ctrl+I)","删除线(Ctrl+Shift+X)"}.Select(name=>{
                            var found=shot.Nodes.Where(n=>n.Role=="Button" && n.Name==name && shot.Views.TaskField(n.Id)!=null).ToArray();
                            Guard(found.Length==1,"D1_FORMAT_BINDING");return found[0].Id;
                        }).ToArray();
                    }
                    var table=shot.Nodes.Where(n=>n.Role=="Button" && n.Name=="表").ToArray();
                    var col=shot.Nodes.Where(n=>n.Role=="Text").Select(n=>(n.Name??"").Replace("\r","").Replace("\n","").Replace(" ","")).ToArray();
                    Console.WriteLine("Note-D1: "+stage+i+" dx="+(box.left-origin.left)+" dy="+(box.top-origin.top)+" table="+(table.Length==1?table[0].Enabled.ToString():"unknown")+" column="+(col.Contains("行1，列1")?"1":col.Contains("行1，列2")?"2":"other")+" baselineField="+D1Field(first,shot));
                    if(previous!=null){
                        previous.Compare(shot,stage+i+" strictSame="+previous.Map["stamp"].Equals(shot.Map["stamp"])+" firstField="+D1Field(previous,shot),"Note-D1");
                        Guard(Object.Equals(first.Views.Document,shot.Views.Document),"D1_DOCUMENT_CHANGED");
                    }
                    var states=formatIds.Select(id=>shot.Views.Find(id).State).ToArray();
                    Guard(states.All(v=>v=="on" || v=="off"),"D1_FORMAT_UNKNOWN");
                    if(closing)Console.WriteLine("Note-D1: post="+i+" ms="+startMs+"-"+clock.ElapsedMilliseconds+" bold="+states[0]+" italic="+states[1]+" strike="+states[2]+" preField="+D1Field(before,shot)+" stableVsPre="+before.Map["stableStamp"].Equals(shot.Map["stableStamp"]));
                    Guard(states[0]==(closing?"off":"on") && states[1]=="on" && states[2]=="off","D1_FORMAT_CHANGED");
                    previous=shot;
                    if(i<samples)System.Threading.Thread.Sleep(closing?85:250);
                }
            }
            return "D1_SAMPLED";
        }
    }
    static string WatchA2(IntPtr h,Json t,int number){
        if(MessageBox.Show("请确认所选空白记事本目视为纯文本。即使 UIA 连续读到已编排格式，也仅比较手动加粗前后差异，不计入验收。若不确定请取消。确定后切回原窗口，等左上角提示再点击。","A2 只读诊断",MessageBoxButtons.OKCancel,MessageBoxIcon.Information,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return "CANCELLED";
        using(var banner=new A2Banner(number)){
            try{return SampleA2(h,t,banner);}
            catch(Exception){banner.Hint("已停止，请勿点击。原因："+controlStage);System.Threading.Thread.Sleep(2500);throw;}
        }
    }
    static string SampleA2(IntPtr h,Json t,A2Banner banner){
        var wait=Stopwatch.StartNew();var foreground=new Stopwatch();
        banner.Hint("等待切回所选窗口，先不要点击加粗");
        while(foreground.ElapsedMilliseconds<1200){
            Application.DoEvents();
            Guard(wait.ElapsedMilliseconds<20000,"BASELINE_FOCUS_TIMEOUT");
            if(GetForegroundWindow()!=h){if(foreground.IsRunning)banner.Hint("未匹配，请切回所选窗口");foreground.Reset();}
            else if(!foreground.IsRunning){foreground.Start();banner.Hint("窗口已匹配，请保持静止");}
            System.Threading.Thread.Sleep(50);
        }
        banner.Hint("请松开按键并停住鼠标，连续静止 2 秒后开始核验");
        bool held;uint baseline=ProbeInput(h,out held);
        var quiet=Stopwatch.StartNew();var idleLimit=Stopwatch.StartNew();
        do{
            Application.DoEvents();System.Threading.Thread.Sleep(50);
            Guard(idleLimit.ElapsedMilliseconds<12000,"BASELINE_NOT_IDLE");
            var current=ProbeInput(h,out held);
            if(held || current!=baseline)quiet.Restart();
            baseline=current;
        }while(quiet.ElapsedMilliseconds<2000);
        PaintSnapshot start=null;string previous=null;int plain=0;
        for(int sample=1;sample<=4;sample++){
            Application.DoEvents();
            banner.Hint("正在核验初始状态 "+sample+"/4，请勿操作");
            if(sample>1)System.Threading.Thread.Sleep(500);
            PatternInput(h,"BASELINE_BEFORE",baseline);Verify(h,t);
            var shot=new PaintSnapshot(h,t,true);
            PatternInput(h,"BASELINE_AFTER",baseline);Verify(h,t);
            Guard(start==null || Object.Equals(start.Views.Document,shot.Views.Document),"BASELINE_DOCUMENT_CHANGED");
            var label=A2Label(shot,"baseline"+sample);
            if(label=="纯文本")plain++;
            if(previous!=null && previous!=label)Console.WriteLine("Note-A2: BASELINE_LABEL_CHANGED");
            previous=label;start=shot;
        }
        Guard(plain==4 || plain==0,"BASELINE_MIXED");
        bool mismatch=plain==0;
        Console.WriteLine("Note-A2: visual=plain uia="+(mismatch?"rich discrepancyOnly=true":"plain"));
        var ids=new List<string>();
        foreach(var pattern in new[]{"^(加粗|粗体|Bold)","^(斜体|Italic)","^(删除线|Strikethrough)"}){
            var matches=start.Nodes.Where(n=>n.Role=="Button" && System.Text.RegularExpressions.Regex.IsMatch(n.Name??"",pattern) && start.Views.TaskField(n.Id)!=null).ToArray();
            Guard(matches.Length==1 && start.Views.Find(matches[0].Id).State=="off","NEED_FORMAT_OFF");ids.Add(matches[0].Id);
        }
        var bold=start.Views.Find(ids[0]);PatternInput(h,"READY");
        banner.Hint(mismatch?"UIA 读到已编排格式。仅当仍显示纯文本时，请单击一次加粗 B":"请单击一次加粗 B，然后松开鼠标并保持静止");
        Console.WriteLine("Note-A2: READY");System.Media.SystemSounds.Asterisk.Play();
        uint epoch=WaitManualOn(h,bold,"WAIT_BOLD",125,banner);PaintSnapshot last=null;
        banner.Hint("正在核验加粗结果，请勿再次点击");
        for(int i=1;i<=4;i++){
            PatternInput(h,"BEFORE",epoch);var next=new PaintSnapshot(h,t,true);PatternInput(h,"AFTER",epoch);
            Console.WriteLine("Note-A2: taskField="+(start.Map["taskStamp"].Equals(next.Map["taskStamp"])?"MATCH":NoteDifference(start.Views,start.Nodes,next.Views,next.Nodes)));
            start.Compare(next,"sample"+i,"Note-A2");
            if(last!=null)last.Compare(next,"settled","Note-A2");
            var displayed=A2Label(next,"after"+i);
            Console.WriteLine("Note-A2: formatted="+(displayed=="已编排格式")+" documentSame="+Object.Equals(start.Views.Document,next.Views.Document)+" tips="+next.Nodes.Count(n=>n.Role=="ToolTip"));
            bool recognized=start.Views.FormatStatus!=null && next.Views.FormatStatus!=null;
            if(recognized)start.Views.CheckStatus(next.Views,bold,"on");
            if(!Object.Equals(start.Views.Document,next.Views.Document)){
                var verdict=NoteRebuild(start.Nodes,next.Nodes,ids[0]);
                Console.WriteLine("Note-A2: rebuild="+verdict);
                var oldNodes=start.Nodes.ToDictionary(n=>n.Id);
                var newNodes=next.Nodes.ToDictionary(n=>n.Id);
                var editor=start.Nodes.Single(n=>n.Role=="Document");
                var replacement=next.Nodes.Single(n=>n.Role=="Document");
                var ep=oldNodes[editor.Parent];var rp=newNodes[replacement.Parent];
                var status=oldNodes[start.Nodes.Single(n=>n.Name=="0 个字符").Parent];
                Console.WriteLine("Note-A2: editorAidSame="+(editor.Aid==replacement.Aid)+" editorNameSame="+(editor.Name==replacement.Name)+" oldEligible="+editor.VisibleWithoutState()+" paneAidSame="+(ep.Aid==rp.Aid)+" paneNameSame="+(ep.Name==rp.Name)+" paneParentSame="+(ep.Parent==rp.Parent)+" oldPaneEligible="+ep.VisibleWithoutState());
                foreach(var x in start.Nodes.Where(x=>newNodes.ContainsKey(x.Id) && x.Role=="Pane" && x.Enabled!=newNodes[x.Id].Enabled))
                    Console.WriteLine("Note-A2: paneEnabledAfter="+newNodes[x.Id].Enabled+" status="+(x==status)+" statusParent="+(x.Id==status.Parent)+" statusSibling="+(x.Parent==status.Parent)+" editorHost="+(x.Id==ep.Parent)+" area="+x.Area+" hidden="+x.Hidden);
                var retained=new HashSet<string>(start.Nodes.Select(n=>n.Id));
                foreach(var n in next.Nodes.Where(n=>n.Role=="TabItem" || n.Role=="Document" || (n.Role=="Pane" && !retained.Contains(n.Id)))){
                    var parent=next.Nodes.FirstOrDefault(p=>p.Id==n.Parent);
                    Console.WriteLine("Note-A2: role="+n.Role+" selected="+(n.Selected=="True")+" parentRole="+(parent==null?"none":parent.Role)+" retainedParent="+retained.Contains(n.Parent)+" eligible="+n.VisibleWithoutState());
                }
                foreach(var n in next.Nodes.Where(n=>n.Role=="Text" && !start.Nodes.Any(x=>x.Id==n.Id)))
                    Console.WriteLine("Note-A2: caption passive="+n.Passive+" empty="+(n.Name=="")+" format="+(n.Name=="已编排格式")+" formatParent="+next.Nodes.Any(p=>p.Id==n.Parent && p.Name=="已编排格式")+" eligible="+n.VisibleWithoutState()+" leaf="+!next.Nodes.Any(p=>p.Parent==n.Id)+" glyph="+A2Glyph(n.Name));
                Guard(!mismatch && verdict=="READY","READ_DOCUMENT");
            }
            for(int k=0;k<ids.Count;k++){
                var current=next.Views.Find(ids[k]);Guard(start.Views.Find(ids[k]).Same(current),"READ_IDENTITY");
                Guard(current.State==(k==0?"on":"off"),"STATE_MISMATCH");
            }
            Console.WriteLine("Note-A2: statusCheck="+(recognized?"OK":"UNRECOGNIZED")+" bold=on italic=off strike=off blank=true");
            if(!recognized && last!=null && last.Map["taskStamp"].Equals(next.Map["taskStamp"]) && last.Map["stableStamp"].Equals(next.Map["stableStamp"]))return "STABLE_STATUS_UNRECOGNIZED";
            if(mismatch && last!=null && last.Map["taskStamp"].Equals(next.Map["taskStamp"]) && last.Map["stableStamp"].Equals(next.Map["stableStamp"]))return "DISCREPANCY_ONLY";
            if(last!=null && last.Map["taskStamp"].Equals(next.Map["taskStamp"]) && last.Map["stableStamp"].Equals(next.Map["stableStamp"]))return start.Map["taskStamp"].Equals(next.Map["taskStamp"])?"STABLE_MATCH":"STABLE_CONTEXT_DIFF";
            last=next;System.Threading.Thread.Sleep(125);
        }
        return "READ_UNSTABLE";
    }
    static string WatchPair(IntPtr h,Json t) {
        var original=new ViewMap();var map=MapState(h,t,views:original,taskView:true);
        Guard(original.App==ViewApp.Note && original.Blank(),"NOT_BLANK_NOTE");
        var ids=new string[3];var before=new ViewBinding[3];
        var names=new[]{"^(加粗|粗体|Bold)","^(斜体|Italic)","^(删除线|Strikethrough)"};
        foreach(Json c in (System.Collections.IEnumerable)map["controls"]) {
            if(!c.ContainsKey("options"))continue;
            for(int i=0;i<3;i++) {
                if(!System.Text.RegularExpressions.Regex.IsMatch((string)c["name"],names[i]))continue;
                Guard(ids[i]==null,"AMBIGUOUS_FORMAT");ids[i]=(string)c["identity"];
                before[i]=original.Find(ids[i]);
            }
        }
        Guard(Array.IndexOf(ids,null)<0,"MISSING_FORMAT");
        Guard(before[0].State=="off" && before[1].State=="off","ALREADY_ON");
        Guard(before[2].State=="off" || before[2].State=="on","UNKNOWN_STRIKE");
        for(int step=0;step<2;step++) {
            var prompt=step==0?"仅单击一次 B 开启加粗":"加粗已核验。仅单击一次 I 开启斜体，保留加粗";
            if(MessageBox.Show(prompt+"。请在确定后切回原记事本，20 秒内完成，保持前台并停止操作。","P211 手动操作 "+(step+1)+"/2",MessageBoxButtons.OKCancel)!=DialogResult.OK)return "CANCELLED";
            Verify(h,t);
            uint input=WaitManualOn(h,before[step],step==0?"WAIT_BOLD":"WAIT_ITALIC",1000);
            string stamp=null;var timer=Stopwatch.StartNew();
            StableFormat("on",delegate {
                Verify(h,t);
                var after=new ViewMap();var current=MapState(h,t,views:after,taskView:true);
                Guard(map["taskStamp"].Equals(current["taskStamp"]),"TASK_CONTEXT_CHANGED");
                Guard(after.App==ViewApp.Note && Object.Equals(original.Document,after.Document) && after.Blank(),"READ_DOCUMENT");
                var bindings=new ViewBinding[3];
                for(int i=0;i<3;i++) {
                    bindings[i]=after.Find(ids[i]);Guard(before[i].Same(bindings[i]),"READ_IDENTITY");
                }
                Guard(bindings[2].State==before[2].State,"STRIKE_CHANGED");
                Guard(step==0?bindings[1].State=="off":bindings[0].State=="on","OTHER_FORMAT_CHANGED");
                stamp=(string)current["stableStamp"];return bindings[step];
            },delegate {
                bool held;var currentInput=ProbeInput(h,out held);
                Guard(!held,"PROBE_KEY_HELD");
                Guard(currentInput==input,"PROBE_NEW_INPUT");
            },()=>timer.ElapsedMilliseconds,()=>System.Threading.Thread.Sleep(125),()=>stamp);
            Console.WriteLine("P211: bold=on italic="+(step==0?"off":"on")+" blank=true strike=unchanged");
        }
        return "COEXIST_OK";
    }
    static string WatchBold(IntPtr h,Json t) {
        var original=new ViewMap();var map=MapState(h,t,views:original);
        string id=null;
        foreach(Json c in (System.Collections.IEnumerable)map["controls"]) {
            if(!c.ContainsKey("options") || !System.Text.RegularExpressions.Regex.IsMatch((string)c["name"],@"^(加粗|粗体|Bold)"))continue;
            Guard(id==null,"AMBIGUOUS");id=(string)c["identity"];
        }
        Guard(id!=null && original.App==ViewApp.Note,"NO_BOLD");
        var before=original.Find(id);Guard(before.State=="off","ALREADY_ON");
        if(MessageBox.Show("确定后切回所选记事本，20 秒内手动单击一次 B 加粗，保持前台并停止操作。","fix4 等待手动加粗",MessageBoxButtons.OKCancel)!=DialogResult.OK)return "CANCELLED";
        uint input=WaitManualOn(h,before,"WAIT_BOLD");
        Verify(h,t);
        int samples=0;string stamp=null;
        var timer=Stopwatch.StartNew();
        StableFormat("on",delegate {
            var after=new ViewMap();var current=MapState(h,t,views:after);
            Guard(after.App==ViewApp.Note,"READ_CONTEXT");
            Guard(Object.Equals(original.Document,after.Document),"READ_DOCUMENT");
            var b=after.Find(id);Guard(before.Same(b),"READ_IDENTITY");
            stamp=(string)current["stableStamp"];samples++;return b;
        },delegate {
            bool pressed;uint currentInput=ProbeInput(h,out pressed);
            Guard(!pressed,"PROBE_KEY_HELD");
            Guard(currentInput==input,"PROBE_NEW_INPUT");
        },()=>timer.ElapsedMilliseconds,()=>System.Threading.Thread.Sleep(125),()=>stamp);
        return "STABLE off->on samples="+samples+" ms="+timer.ElapsedMilliseconds;
    }
    static uint WaitManualOn(IntPtr h,ViewBinding before,string stage,int quietMs=350,A2Banner banner=null) {
        controlStage=stage;
        Func<bool> active;
        if(before.Mode=="select") {
            var selection=SelectionOf(before.Node);active=()=>selection.Current.IsSelected;
        }else{
            var toggle=(TogglePattern)before.Node.GetCurrentPattern(TogglePattern.Pattern);active=()=>toggle.Current.ToggleState==ToggleState.On;
        }
        var timer=Stopwatch.StartNew();
        while(timer.ElapsedMilliseconds<20000){
            if(banner!=null)Application.DoEvents();
            if(GetForegroundWindow()==h && active() && GetAsyncKeyState(1)>=0)break;
            System.Threading.Thread.Sleep(60);
        }
        Guard(timer.ElapsedMilliseconds<20000,"WAIT_TIMEOUT");
        if(banner!=null)banner.Hint("已检测到加粗，请勿再次点击。请松开按键，停住鼠标");
        // Only in the manual probe: allow the initiating gesture to finish before sampling.
        bool held;uint input=ProbeInput(h,out held);
        var quiet=Stopwatch.StartNew(); timer.Restart();
        while(held || quiet.ElapsedMilliseconds<quietMs){
            if(banner!=null)Application.DoEvents();
            Guard(timer.ElapsedMilliseconds<quietMs+(banner==null?3000:10000),held?"PROBE_KEY_HELD":"PROBE_NOT_IDLE");
            System.Threading.Thread.Sleep(25);
            var next=ProbeInput(h,out held);
            if(held || next!=input)quiet.Restart();
            input=next;
        }
        Guard(active(),stage=="WAIT_PENCIL"?"PROBE_PENCIL_CHANGED":stage=="WAIT_BOLD"?"PROBE_BOLD_CHANGED":"PROBE_ITALIC_CHANGED");
        return input;
    }
}
