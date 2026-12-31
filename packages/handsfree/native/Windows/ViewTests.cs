using System;
using System.IO;
using Json=System.Collections.Generic.Dictionary<string,object>;

// Separate entry point. No desktop enumeration, input, or installed application launch.
static partial class ReadOnly {
    static int assertions;
    static void Expect(bool pass) {
        if(!pass) throw new Exception("view assertion "+(assertions+1));
        assertions++;
    }
    static void Reject(Action action,string reason) {
        try { action(); } catch(InvalidOperationException) { Expect(controlStage==reason); return; }
        throw new Exception("expected "+reason);
    }
    static ViewBinding Slider(double value) {
        var b=new ViewBinding{Kind="zoom",Public=true};
        Expect(b.Zoom(0,10,1,value,false));
        return b;
    }
    static string Projection(TaskNode node,ViewMap map,ViewBinding binding) {
        using(var stream=new MemoryStream())
        using(var writer=new BinaryWriter(stream)) {
            node.Write(writer,map,binding);
            writer.Flush(); return Convert.ToBase64String(stream.ToArray());
        }
    }
    static TaskNode NoteNode(string id,string parent,string role,string name) {
        return new TaskNode{Id=id,Parent=parent,Role=role,Name=name,Aid="",Enabled=true,Area=true,
            Visible=true,Toggle="",Selected="",Expand="",Range=""};
    }
    static void TestD1Fields(){
        var a=NoteNode("table","toolbar","Button","表");a.Enabled=false;
        var b=NoteNode("caret","bar","Text","行 1，\n列 2");b.Passive=true;
        var left=new System.Collections.Generic.List<TaskNode>{a,b};
        var initial=new ViewMap{App=ViewApp.Note,VerifiedBlank=true};
        var stamp=TaskStamp(new Json(),left,initial);
        for(int mask=0;mask<4;mask++){
            var t=NoteNode("table","toolbar","Button","表");t.Enabled=(mask&1)!=0;
            var c=NoteNode("caret","bar","Text",(mask&2)!=0?"行 1，\n列 1":b.Name);c.Passive=true;
            var right=new System.Collections.Generic.List<TaskNode>{t,c};
            var after=new ViewMap{App=ViewApp.Note,VerifiedBlank=true};
            Expect((stamp==TaskStamp(new Json(),right,after))==(mask==0));
            if(mask!=0)Expect(NoteDifference(initial,left,after,right)==(mask==2?"NAME":"ENABLED"));
        }
    }
    static void TestNoteRebuild(){
        Func<bool,System.Collections.Generic.List<TaskNode>> tree=rich=>{
            var tab=NoteNode("tab","root","TabItem","无标题. 未修改。");tab.Selected="True";
            var bold=NoteNode("bold","root","Button","加粗(Ctrl+B)");bold.Toggle=rich?"On":"Off";
            var host=NoteNode("host","root","Pane","");host.Enabled=rich;
            var bar=NoteNode("bar","host","Pane","");bar.Enabled=rich;bar.Visible=false;
            var panel=NoteNode(rich?"new":"old","root","Pane","");
            var result=new System.Collections.Generic.List<TaskNode>{NoteNode("root","","Window",""),tab,bold,host,panel,NoteNode(rich?"d2":"d1",panel.Id,"Document",""),bar,NoteNode("count","bar","Text","0 个字符")};
            if(rich){result.Add(NoteNode("rich","bar","Button","已编排格式"));result.Add(NoteNode("caption","rich","Text","已编排格式"));result.Add(NoteNode("decoration","rich","Text","\uEF01"));}
            else result.Add(NoteNode("plain","bar","Text","纯文本"));
            foreach(var n in result)n.Passive=n.Role=="Text";
            return result;
        };
        var baseline=tree(false);
        Expect(NoteRebuild(baseline,tree(true),"bold")=="READY");
        var before=new ViewMap{App=ViewApp.Note,VerifiedBlank=true};
        var after=new ViewMap{App=ViewApp.Note,VerifiedBlank=true};
        var next=tree(true);var target=new Json();
        var initial=TaskStamp(target,baseline,before);var post=TaskStamp(target,next,after);
        Expect(initial!=post && before.FormatStatus==null && after.FormatStatus==null);
        var action=new ViewBinding{Kind="format"};action.Switch(false,false);
        before.CheckStatus(after,action,"on");
        Expect(post==TaskStamp(target,tree(true),new ViewMap{App=ViewApp.Note,VerifiedBlank=true}));
        next[10].Name="\uEF02";
        Expect(post!=TaskStamp(target,next,new ViewMap{App=ViewApp.Note,VerifiedBlank=true}));
        foreach(var mutate in new Action<System.Collections.Generic.List<TaskNode>>[]{
            n=>n[1].Id="other",n=>n[1].Selected="False",n=>n[1].Name="modified",n=>n[2].Toggle="Off",
            n=>n[3].Enabled=false,n=>n[4].Parent="host",n=>n[5].Parent="root",n=>n[5].Aid="other",
            n=>n[6].Visible=true,n=>n[7].Name="1 个字符",n=>n[8].Parent="host",n=>n[9].Passive=false,
            n=>n[10].Parent="bold",n=>n[10].Name="unexpected",n=>n[10].Name="\uE70Dextra",n=>n[10].Name="",n=>n[10].Passive=false,n=>n.Add(NoteNode("popup","root","Window","")),
            n=>n[10].Name="A",n=>n[10].Name="\uE001\uE002",n=>n[10].Name="已编排格式",n=>n[10].Hidden=true,n=>n[10].Toggle="Off",n=>n[10].Name="\u200B"}){
            var changed=tree(true);mutate(changed);Expect(NoteRebuild(baseline,changed,"bold")!="READY");
        }
    }
    static void TestNotePane() {
        var target=new Json();
        var pane=NoteNode("pane","window","Pane","");
        var count=NoteNode("count","pane","Text","0 个字符");
        var label=NoteNode("plain","pane","Text","纯文本");
        var nodes=new System.Collections.Generic.List<TaskNode>{pane,count,label};
        Func<ViewMap> blank=()=>new ViewMap{App=ViewApp.Note,VerifiedBlank=true};
        var before=blank();
        var stamp=TaskStamp(target,nodes,before);
        Expect(before.FormatStatus=="纯文本");
        var after=blank();
        label.Id="rich"; label.Role="Button"; label.Name="已编排格式";
        Expect(stamp==TaskStamp(target,nodes,after) && after.FormatStatus=="已编排格式");
        var prior=new System.Collections.Generic.List<TaskNode>{pane,NoteNode("count","pane","Text","0 个字符"),NoteNode("plain","pane","Text","纯文本")};
        Expect(NoteDifference(before,prior,after,nodes)=="STAMP");
        Action<string> checkField=field=>{
            var observed=blank();Expect(TaskStamp(target,nodes,observed)!=stamp);
            Expect(NoteDifference(before,prior,observed,nodes)==field);
        };
        count.Id="new";checkField("IDENTITY");count.Id="count";
        count.Aid="changed";checkField("AID");count.Aid=prior[1].Aid;
        count.Parent="other";checkField("PARENT");count.Parent="pane";
        label.Expand="Collapsed";checkField("STATUS_MATCH");label.Expand="";
        nodes.Add(NoteNode("tip","window","ToolTip",""));checkField("ADDED");nodes.RemoveAt(3);
        // A2: model a status button with its own caption, not a second sibling button.
        var caption=NoteNode("caption","rich","Text","已编排格式");
        nodes.Add(caption);
        var nested=blank();
        Expect(TaskStamp(target,nodes,nested)!=stamp && nested.FormatStatus==null);
        Expect(NoteDifference(before,prior,nested,nodes)=="ADDED");
        pane.Visible=false;
        var plainPane=blank();var richPane=blank();
        Expect(TaskStamp(target,prior,plainPane)!=TaskStamp(target,nodes,richPane));
        Expect(plainPane.FormatStatus==null && richPane.FormatStatus==null);
        Expect(NoteDifference(plainPane,prior,richPane,nodes)=="ADDED");
        nodes.RemoveAt(3);pane.Visible=true;
        // A2: removing the extra caption cannot make a replaced editor trustworthy.
        var oldTree=new System.Collections.Generic.List<TaskNode>(prior);
        var newTree=new System.Collections.Generic.List<TaskNode>(nodes);
        oldTree.Insert(0,NoteNode("editor1","window","Document",""));
        newTree.Insert(0,NoteNode("editor2","window","Document",""));
        var oldView=blank();var newView=blank();
        var oldStamp=TaskStamp(target,oldTree,oldView);
        Expect(oldStamp!=TaskStamp(target,newTree,newView));
        Expect(NoteDifference(oldView,oldTree,newView,newTree)=="IDENTITY");
        newTree.Add(caption);var expanded=blank();
        Expect(oldStamp!=TaskStamp(target,newTree,expanded));
        Expect(NoteDifference(oldView,oldTree,expanded,newTree)=="ADDED");
        var bold=new ViewBinding{Kind="format"}; bold.Switch(false,false);
        before.CheckStatus(after,bold,"on");
        Reject(()=>before.CheckStatus(after,bold,"off"),"READ_CONTEXT");
        Reject(()=>after.CheckStatus(before,bold,"on"),"READ_CONTEXT");
        label.Id="other";
        var replaced=blank();
        TaskStamp(target,nodes,replaced);
        Reject(()=>after.CheckStatus(replaced,bold,"on"),"READ_CONTEXT");
        label.Id="rich";
        foreach(var change in new Action[]{
            ()=>count.Hidden=true,()=>count.Parent="other",()=>count.Name="1 个字符",
            ()=>count.Role="Button",()=>count.Selected="True",()=>count.Enabled=false,
            ()=>pane.Role="Group",()=>pane.Visible=false,()=>label.Toggle="Off",
            ()=>label.Enabled=false,()=>label.Area=false,()=>label.Role="Text",
            ()=>nodes.Add(NoteNode("extra","pane","Text","0 个字符")),
            ()=>nodes.Add(NoteNode("extra","other","Text","纯文本")),
            ()=>nodes.RemoveAt(1)}) {
            change();
            var invalid=blank();
            Expect(stamp!=TaskStamp(target,nodes,invalid) && invalid.FormatStatus==null);
            nodes.Clear();
            pane=NoteNode("pane","window","Pane","");
            count=NoteNode("count","pane","Text","0 个字符");
            label=NoteNode("rich","pane","Button","已编排格式");
            nodes.AddRange(new[]{pane,count,label});
        }
        foreach(var invalid in new[]{new ViewMap{App=ViewApp.Note},new ViewMap{App=ViewApp.Paint,VerifiedBlank=true}})
            Expect(stamp!=TaskStamp(target,nodes,invalid) && invalid.FormatStatus==null);
        count.Id="replacement";
        Expect(stamp!=TaskStamp(target,nodes,blank()));
        count.Id="count";
        pane.Id=count.Parent=label.Parent="different";
        Expect(stamp!=TaskStamp(target,nodes,blank()));
    }
    static void TestTipReplacement(){
        var root=new IntPtr(42);
        Func<bool,TaskNode[]> frame=after=>{
            var nodes=new System.Collections.Generic.List<TaskNode>{
                new TaskNode{Id="w",Role="Window",PaintRoot=root},new TaskNode{Id="other",Role="Window",PaintRoot=root},
                new TaskNode{Id="p",Role="Button",Name="铅笔",Toggle="On"},
                new TaskNode{Id="z",Role="Slider",Name="缩放",Range=after?"101":"100"},
                new TaskNode{Id="s",Role="ScrollBar",Range=after?"8":"6"}};
            string parent="w";
            foreach(var role in new[]{"Pane","Pane","Window","ToolTip","Text"}){
                string name=(after?"new":"old")+nodes.Count;
                nodes.Add(new TaskNode{Id=name,Parent=parent,Role=role,PaintRoot=root,Enabled=true,HoverVerified=true});parent=name;
            }
            return nodes.ToArray();
        };
        var original=frame(false);
        Expect(ZoomChange(original,frame(true),"z")=="READY");
        foreach(var mutate in new Action<TaskNode[]>[]{a=>a[5].Parent="other",a=>a[9].Parent="w",a=>a[7].PaintRoot=new IntPtr(43),
            a=>a[6].HoverVerified=false,a=>a[7].Role="Button",a=>a[8].InStatus=true,a=>a[9].Enabled=false,
            a=>a[2].Toggle="Off",a=>a[3].Range="102",a=>a[3].Id="replaced",a=>a[4].Enabled=true,a=>a[8].Id="old8",
            a=>Array.Reverse(a,2,2)}){
            var changed=frame(true);mutate(changed);Expect(ZoomChange(original,changed,"z")!="READY");
        }
        var extra=frame(true);Array.Resize(ref extra,11);extra[10]=new TaskNode{Id="extra",Role="Button"};
        Expect(ZoomChange(original,extra,"z")=="COUNT");
        original[8].HoverVerified=false;Expect(ZoomChange(original,frame(true),"z")=="IDENTITY");
    }
    static void TaskTests() {
        TestTipReplacement();
        int attempts=0,delay=0;var zoomResult=new ViewBinding();
        Expect(StableZoom(delegate {
            attempts++;if(attempts==1)Expect(delay==1250);
            if(attempts==2)throw new System.Windows.Automation.ElementNotAvailableException();
            return zoomResult;
        },delegate{},()=>delay+=125,()=>delay,()=>"pair",v=>true)==zoomResult && attempts==4);
        attempts=0;
        Reject(()=>StableZoom(delegate {attempts++;throw new System.Windows.Automation.ElementNotAvailableException();},delegate{},delegate{},()=>0,()=>"pair",v=>true),"READ_STALE");
        Expect(attempts==3);
        foreach(var reason in new[]{"UNSAFE_TREE","READ_IDENTITY","READ_CONTEXT","TAKEOVER"}){
            attempts=0;
            Reject(()=>StableZoom(delegate {attempts++;Guard(false,reason);return zoomResult;},delegate{},delegate{},()=>0,()=>"pair",v=>true),reason);
            Expect(attempts==1);
        }
        Reject(()=>StableZoom(()=>zoomResult,delegate{},delegate{},()=>6500,()=>"pair",v=>true),"READ_TIMEOUT");
        Reject(()=>StableZoom(()=>zoomResult,delegate{},delegate{},()=>0,()=>"pair",v=>false),"READ_MISMATCH");
        Expect(HoverModes("Pane") && HoverModes("Window",10017) && HoverModes("ToolTip",10017));
        Expect(HoverModes("Text",10014,10017) && HoverModes("Text",10017,10014));
        Expect(!HoverModes("Window",10017,10000) && !HoverModes("Text",10017,10017));
        Expect(!HoverModes("Button",10017) && !HoverModes("ToolTip",10014,10017));
        Func<bool,System.Collections.Generic.List<TaskNode>> paintNodes=on=>new System.Collections.Generic.List<TaskNode>{
            new TaskNode{Id="p",Role="Pane"},new TaskNode{Id="g",Role="Group",Parent="p",Name=on?"铅笔":"画笔"},
            new TaskNode{Id="t",Role="Button",Name="铅笔",Toggle=on?"On":"Off"},
            new TaskNode{Id="b",Role="RadioButton",Name="画笔",Selected=on?"False":"True"},
            new TaskNode{Id="s",Role="Slider",Name="大小",Range=on?"1":"5"},new TaskNode{Id="c",Role="Custom"}};
        var p0=paintNodes(false);var p1=paintNodes(true);
        p1.Add(new TaskNode{Id="txt",Role="Text",Parent="c",Passive=true});
        Expect(PencilDelta(p0,p1,"t"));Expect(!PencilDelta(p0,p1,"other"));
        p1[6].Passive=false;Expect(!PencilDelta(p0,p1,"t"));p1[6].Passive=true;
        p1[4].Name="缩放";Expect(!PencilDelta(p0,p1,"t"));p1[4].Name="大小";
        p1[3].Enabled=true;Expect(!PencilDelta(p0,p1,"t"));
        Expect(PencilChange(p0,p1,"t")=="ACCESS");
        var pending=paintNodes(true);pending[1].Name="画笔";
        Expect(PencilChange(p0,pending,"t")=="PENDING");
        pending[4].Id="other";Expect(PencilChange(p0,pending,"t")=="IDENTITY");
        pending[4].Id="s";pending[4].Hidden=true;Expect(PencilChange(p0,pending,"t")=="VISIBILITY");
        Expect(PencilChange(p0,p0,"t")=="UNRELATED");
        var pair=paintNodes(true);var stats=new Json();
        pair.Add(new TaskNode{Id="x",Role="Text",Parent="c",Passive=true});
        pair.Add(new TaskNode{Id="y",Role="Text",Parent="c",Passive=true});
        Expect(PencilChange(p0,pair,"t",stats)=="READY");
        Expect((int)((Json)((Json)stats["added"])["roles"])["Decoration"]==2);
        var old=paintNodes(false);old.Add(pair[6]);old.Add(pair[7]);
        Expect(PencilChange(old,paintNodes(true),"t",stats)=="READY");
        Expect((int)((Json)stats["removed"])["count"]==2);
        pair[7].InStatus=true;Expect(!PencilDelta(p0,pair,"t"));pair[7].InStatus=false;
        pair[6].Passive=false;Expect(!PencilDelta(p0,pair,"t"));pair[6].Passive=true;
        pair.Add(new TaskNode{Id="z",Role="Text",Parent="c",Passive=true});Expect(!PencilDelta(p0,pair,"t"));
        pair.RemoveAt(6);Expect(PencilChange(old,pair,"t")=="IDENTITY");
        pair.Reverse();Expect(!PencilDelta(p0,pair,"t"));
        var popup=paintNodes(true);
        popup.Add(new TaskNode{Id="wrap",Parent="p",Role="Pane",Inert=true});
        popup.Add(new TaskNode{Id="tip",Parent="wrap",Role="ToolTip",Inert=true});
        popup.Add(new TaskNode{Id="caption",Parent="tip",Role="Text",Inert=true});
        var snapshot=new Json();
        Expect(PencilChange(p0,popup,"t",snapshot)=="PENDING");
        Expect((string)snapshot["pencil"]=="on" && ((System.Collections.Generic.List<Json>)snapshot["shape"]).Count==3);
        popup[7].Inert=false;Expect(PencilChange(p0,popup,"t")=="COUNT");popup[7].Inert=true;
        popup[7].Role="Window";Expect(PencilChange(p0,popup,"t")=="COUNT");popup[7].Role="ToolTip";
        popup[8].Parent="p";Expect(PencilChange(p0,popup,"t")=="COUNT");popup[8].Parent="tip";
        popup[3].Enabled=true;Expect(PencilChange(p0,popup,"t")=="ACCESS");
        var chain=paintNodes(true);string anchor="p";
        foreach(var role in new[]{"Pane","Pane","Window","ToolTip","Text"}){
            var child=new TaskNode{Id="tip"+chain.Count,Role=role,Parent=anchor,Inert=true};chain.Add(child);anchor=child.Id;
        }
        var trace=new Json();Expect(PencilChange(p0,chain,"t",trace)=="PENDING" && trace.ContainsKey("tipWait"));
        chain[9].Parent="p";Expect(!PencilDelta(p0,chain,"t") && PencilChange(p0,chain,"t")=="COUNT");chain[9].Parent="tip8";
        chain[10].Role="Button";Expect(PencilChange(p0,chain,"t")=="COUNT");chain[10].Role="Text";
        chain[8].Inert=false;Expect(PencilChange(p0,chain,"t")=="COUNT");
        var tipNodes=chain.GetRange(6,5).ToArray();
        foreach(var n in tipNodes)n.HoverVerified=true;
        var z0=new System.Collections.Generic.List<TaskNode>{new TaskNode{Id="p",Role="Pane"},new TaskNode{Id="bar",Role="ScrollBar",Range="4"},new TaskNode{Id="c",Role="Custom"},new TaskNode{Id="tool",Role="Button",Name="铅笔",Toggle="On"},new TaskNode{Id="z",Role="Slider",Name="缩放",Range="100"}};
        var z1=new System.Collections.Generic.List<TaskNode>(z0);
        z0.AddRange(tipNodes);
        z1[1]=new TaskNode{Id="bar",Role="ScrollBar",Range="5"};
        z1[4]=new TaskNode{Id="z",Role="Slider",Name="缩放",Range="101"};
        z1.Add(new TaskNode{Id="new",Parent="c",Role="Text",Passive=true});
        Expect(ZoomChange(z0.ToArray(),z1.ToArray(),"z")=="READY");
        z1.Add(new TaskNode{Id="extra",Parent="new",Role="PrivateRole",Name="secret"});
        Expect(ZoomChange(z0.ToArray(),z1.ToArray(),"z")=="COUNT");
        var evidence=ZoomEvidence(z0.ToArray(),z1.ToArray(),"z");
        var extra=((Json[])evidence["plus"])[1];
        Expect((string)evidence["zoom"]=="101" && (int)evidence["barChanges"]==1);
        Expect((int)extra["parent"]==0 && (string)extra["role"]=="Other" && !extra.ContainsKey("name") && !extra.ContainsKey("id"));
        Expect(((Json[])evidence["minus"]).Length==5);z1.RemoveAt(6);
        z1[5].Passive=false;Expect(ZoomChange(z0.ToArray(),z1.ToArray(),"z")=="ADDED");z1[5].Passive=true;
        z1[4].Range="102";Expect(ZoomChange(z0.ToArray(),z1.ToArray(),"z")=="RANGE");z1[4].Range="101";
        z1[1].Enabled=true;Expect(ZoomChange(z0.ToArray(),z1.ToArray(),"z")=="ACCESS");z1[1].Enabled=false;
        tipNodes[1].HoverVerified=false;Expect(ZoomChange(z0.ToArray(),z1.ToArray(),"z")=="IDENTITY");tipNodes[1].HoverVerified=true;
        Expect(PencilChange(p0,chain,"t")=="READY");
        chain[3].Enabled=true;Expect(PencilChange(p0,chain,"t")=="ACCESS");chain[3].Enabled=false;
        chain[8].HoverVerified=false;Expect(!PencilDelta(p0,chain,"t"));
        Expect(HoverChain(tipNodes));tipNodes[4].Parent="p";Expect(!HoverChain(tipNodes));
        var hover=paintNodes(false).ToArray();
        Expect(HoverCompare(p0.ToArray(),hover)=="MATCH");
        hover[2].Toggle="On";Expect(HoverCompare(p0.ToArray(),hover)=="STATE");
        hover[2].Id="replacement";Expect(HoverCompare(p0.ToArray(),hover)=="IDENTITY_OR_ORDER");
        Expect(HoverCompare(p0.ToArray(),chain.ToArray())=="COUNT");
        Expect(TipPattern("Window",System.Windows.Automation.WindowPattern.Pattern.Id,false,false));
        Expect(!TipPattern("Window",System.Windows.Automation.WindowPattern.Pattern.Id,false,true));
        Expect(TipPattern("Text",System.Windows.Automation.TextPattern.Pattern.Id,false,false));
        Expect(!TipPattern("Text",System.Windows.Automation.InvokePattern.Pattern.Id,false,false));
        Expect(!TipPattern("Text",System.Windows.Automation.ValuePattern.Pattern.Id,false,false));
        Expect(TipPattern("Text",System.Windows.Automation.ValuePattern.Pattern.Id,true,false));
        Expect(InputEpoch(uint.MaxValue)=="4294967295");
        CheckEpoch("0",0);
        Reject(()=>CheckEpoch("01",1),"TAKEOVER");
        Reject(()=>CheckEpoch("4294967295",0),"TAKEOVER");
        var map=new Json{{"stamp","strict"},{"taskStamp","base"}};
        CheckViewMap(map,"strict",null);
        CheckViewMap(map,"strict","base");
        Reject(()=>CheckViewMap(map,"strict","other"),"CHANGED");
        Reject(()=>CheckViewMap(map,"old","base"),"CHANGED");
        var target=new Json{{"hwnd","0"},{"pid",0},{"app",""},{"start",""},{"title",""}};
        foreach(object bad in new object[]{null,1,"01","-1","4294967296"})
            Reject(()=>ViewControl(new Json{{"target",target},{"identity","x"},{"stamp",new string('x',44)},{"value","on"},{"inputEpoch",bad}}),"INVALID_REQUEST");
        var node=new TaskNode{Id="id",Parent="bar",Role="Button",Name="加粗",Aid="b",Enabled=true,Area=true,Visible=true,
            Toggle="Off",Selected="",Expand="",Range=""};
        var note=new ViewMap{App=ViewApp.Note,VerifiedBlank=true};
        var format=new ViewBinding{Kind="format",Role="Button"}; format.Switch(false,false);
        foreach(string name in new[]{"加粗(Ctrl+B)","斜体(Ctrl+I)","删除线(Ctrl+Shift+X)"}) {
            format.Name=name;
            var item=new Json{{"role","Button"},{"name",name},{"enabled",true}};
            format.Describe(item); Expect((string)item["state"]=="off");
        }
        string initial=Projection(node,note,format),unbound=Projection(node,note,null);
        node.Toggle="On";
        Expect(initial==Projection(node,note,format) && unbound!=Projection(node,note,null));
        node.Id="replacement"; Expect(initial!=Projection(node,note,format));
        node.Toggle=""; node.Role="Text"; node.Name="纯文本"; node.InStatus=true;
        string plain=Projection(node,note,null);
        var rich=new ViewMap{App=ViewApp.Note,VerifiedBlank=true};
        node.Role="Button"; node.Name="已编排格式"; node.Id="changed";
        Expect(plain==Projection(node,rich,null));
        note.CheckStatus(rich,format,"on");
        Reject(()=>rich.CheckStatus(note,format,"on"),"READ_CONTEXT");
        Reject(()=>note.CheckStatus(rich,format,"off"),"READ_CONTEXT");
        node.InStatus=false; Expect(plain!=Projection(node,note,null));
        var paint=new ViewMap{App=ViewApp.Paint};
        var tool=new ViewBinding{Kind="tool",Role="RadioButton",Name="铅笔"}; tool.Switch(true,true);
        var selected=new Json{{"role",tool.Role},{"name",tool.Name},{"enabled",true},{"capabilities",new[]{"inspect"}}};
        tool.Describe(selected);
        Expect((string)selected["state"]=="on" && ((string[])selected["options"]).Length==0 && String.Join(",",(string[])selected["capabilities"])=="inspect");
        Reject(()=>ViewOnce(tool,"on",delegate{},()=>tool),"CONTROL_DENIED");
        node.Role=tool.Role; node.Name=tool.Name; node.Selected="True";
        string chosen=Projection(node,paint,tool);
        node.Selected="False"; Expect(chosen==Projection(node,paint,tool));
        node.Selected=""; node.Role="Slider"; node.Name="Zoom"; node.Range="3";
        var slider=Slider(3); string zoom=Projection(node,paint,slider);
        node.Range="4"; Expect(zoom==Projection(node,paint,slider));
        node.Enabled=false; Expect(zoom!=Projection(node,paint,slider));
        int sent=0; slider.Dispatch=v=>sent++;
        Reject(()=>ViewOnce(slider,"up",()=>CheckEpoch("1",2),()=>Slider(4)),"TAKEOVER");
        Expect(sent==0);
        Reject(()=>ViewOnce(slider,"up",()=>CheckEpoch("1",1),delegate { CheckEpoch("1",2); return Slider(4); }),"TAKEOVER");
        Expect(sent==1);
    }
    static PaintChoice ToolSample(bool after,string context="same",string role="List",string tool="Pencil",string parent="tools") {
        var snapshot=new PaintChoice("p",id=>{
            var b=new ViewBinding{Role="ListItem",Parent=parent,Kind="tool",Name=id=="p"?tool:"Eraser",Aid="",Public=true};
            b.Switch((id=="p")==after,true);
            return b;
        });
        snapshot.Context=context;
        snapshot.Bind(role,"tools",new System.Collections.Generic.List<string>{"p","e"},new System.Collections.Generic.List<bool>{after,!after});
        return snapshot;
    }
    static void TestChoiceOnce() {
        Expect(ChoiceScan.Shape(true,1,0) && ChoiceScan.Shape(true,0,2) && ChoiceScan.Shape(false,0,2));
        Expect(!ChoiceScan.Shape(true,2,0) && !ChoiceScan.Shape(true,1,1) && !ChoiceScan.Shape(false,1,0));
        Expect(ChoiceScan.Resolve(null,"a",true,false)=="a" && ChoiceScan.Resolve("a",null,true,true)=="a");
        Expect(ChoiceScan.Resolve("a","b",true,false)==null && ChoiceScan.Resolve("","a",true,false)==null);
        Expect(ChoiceScan.Resolve(null,"a",true,true)==null && ChoiceScan.Resolve("a",null,true,false)==null);
        Reject(()=>ToolSample(false,role:"ComboBox"),"CONTROL_DENIED");
        Reject(()=>ToolSample(false,tool:"Red"),"CONTROL_DENIED");
        Reject(()=>ToolSample(false,tool:"Unknown"),"CONTROL_DENIED");
        Reject(()=>ToolSample(false,tool:"Eraser"),"CONTROL_DENIED");
        Reject(()=>ToolSample(false,parent:"other"),"CONTROL_DENIED");
        int calls=0,samples=0;
        Func<Json> send=()=>{calls++;return new Json{{"ok",true},{"verified",true},{"state","on"}};};
        Func<bool,PaintChoice> read=after=>ToolSample(after);
        Reject(()=>PaintChoice.Once("p",null,()=>1,read,send),"INVALID_REQUEST");
        Reject(()=>PaintChoice.Once("e","1",()=>1,read,send),"CONTROL_DENIED");
        Reject(()=>PaintChoice.Once("p","1",()=>1,after=>ToolSample(true),send),"CHANGED");
        Reject(()=>PaintChoice.Once("p","1",()=>1,after=>ToolSample(false,(samples++).ToString()),send),"CHANGED");
        uint input=1;
        Reject(()=>PaintChoice.Once("p","1",()=>input++,read,send),"TAKEOVER");
        Expect(calls==0);
        Expect((bool)PaintChoice.Once("p","1",()=>1,read,send)["ok"] && calls==1);
        foreach(Func<bool,PaintChoice> bad in new Func<bool,PaintChoice>[] {after=>ToolSample(false),
            after=>ToolSample(after,after?"reordered":"same"),after=>ToolSample(after,tool:after?"Brush":"Pencil")}) {
            int prior=calls;
            var reply=PaintChoice.Once("p","1",()=>1,bad,send);
            Expect(calls==prior+1 && !(bool)reply["ok"] && (bool)reply["mayHaveExecuted"] && !(bool)reply["retry"]);
        }
        input=1;
        var lost=PaintChoice.Once("p","1",()=>input,read,()=>{input++;return send();});
        Expect(!(bool)lost["ok"] && !(bool)lost["retry"] && calls==5);
        var uncertain=PaintChoice.Once("p","1",()=>1,read,delegate {calls++;throw new InvalidOperationException();});
        Expect((bool)uncertain["mayHaveExecuted"] && !(bool)uncertain["retry"] && calls==6);
    }
    static void TestChoiceEvidence() {
        TestChoiceOnce();
        var states=new System.Collections.Generic.List<bool>{false,true,false};
        foreach(string role in new[]{"List","ComboBox"}) {
            var group=ChoiceScan.Project(role,states,1);
            Expect(group.Count==2 && (string)group["role"]==role && String.Join(",",(bool[])group["selected"])=="False,True,False");
            Expect(ChoiceScan.Project(role,states,0)==null && ChoiceScan.Project(role,states,-1)==null);
        }
        Expect(ChoiceScan.Project("ListItem",states,1)==null);
        states[0]=true;Expect(ChoiceScan.Project("List",states,0)==null);
        states[0]=states[1]=false;Expect(ChoiceScan.Project("List",states,-1)==null);
        states.AddRange(new bool[62]);states[1]=true;Expect(ChoiceScan.Project("List",states,1)==null);
        foreach(string role in new[]{"Document","Edit","Custom","MenuItem","ListItem","Window"})Expect(!ChoiceScan.Branch(role));
        Expect(ChoiceScan.Branch("ToolBar") && ChoiceScan.Branch("Pane"));
        foreach(string app in new[]{"explorer","JWChecklist","JWRequest","Calculator"}) {
            var target=new Json{{"app",app},{"hwnd","0"}};
            var request=new Json{{"target",target},{"image",false},{"choiceEvidence",true}};
            Reject(()=>VisualMap(request),"APP_DENIED");
            request["image"]=true;Reject(()=>VisualMap(request),"INVALID_REQUEST");
            request["image"]=false;request["awaitView"]=true;Reject(()=>VisualMap(request),"INVALID_REQUEST");
        }
        Expect(ViewTrust(Path.Combine(Environment.SystemDirectory,"notepad.exe"),"","Notepad")==ViewApp.Note);
        Expect(ViewTrust(@"C:\Users\Public\notepad.exe","","Notepad")==ViewApp.None);
    }
    static void Main() {
        TestChoiceEvidence();
        TestNotePane();
        TestNoteRebuild();
        TestD1Fields();
        Expect(VisualRole(null)=="Unknown" && !mapRoles.Contains("Unknown"));
        Expect(VisualRole(System.Windows.Automation.ControlType.Button)=="Button");
        Expect(CaptionGate("无标题 - 记事本")==null);
        Expect(CaptionGate("无标题")=="VIEW_TITLE_SHORT");
        Expect(CaptionGate("无标题 - Windows 记事本")=="VIEW_TITLE_WINDOWS");
        Expect(CaptionGate("private.txt - Notepad")=="VIEW_TITLE_OTHER");
        Expect(CaptionGate("记事本")=="VIEW_TITLE_APP");
        Expect(CaptionGate("无标题 – 记事本")==null);
        Expect(CaptionGate("*无标题 - 记事本")=="VIEW_TITLE_OTHER");
        Expect(ViewMap.UntitledTab("无标题. 未修改。") && !ViewMap.UntitledTab("无标题. 已修改。"));
        Expect(TreeFailure("TREE_CHILD",new System.Windows.Automation.ElementNotAvailableException())=="TREE_CHILD_STALE");
        Expect(TreeFailure("TREE_SIBLING",new System.Runtime.InteropServices.COMException("private"))=="TREE_SIBLING_COM");
        const string fake=@"C:\Users\Public\mspaint.exe";
        Expect(ViewTrust(fake,"","MSPaintApp")==ViewApp.None);
        Expect(ViewTrust(fake,"Microsoft.Paint_8wekyb3d8bbwe","MSPaintApp")==ViewApp.Paint);
        Expect(ViewTrust(Path.Combine(Environment.SystemDirectory,"mspaint.exe"),"","MSPaintApp")==ViewApp.Paint);
        Expect(ViewTrust(fake,"Microsoft.Paint_8wekyb3d8bbwe","#32770")==ViewApp.None);
        Expect(ViewTrust(@"C:\Windows\explorer.exe","","CabinetWClass")==ViewApp.None);
        var shell=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe");
        Expect(FolderHost(shell,"CabinetWClass"));
        Expect(!FolderHost(fake,"CabinetWClass") && !FolderHost(shell,"#32770"));
        Expect(!DeniedTitle("测试 - 文件资源管理器",true));
        Expect(DeniedTitle("测试 - 文件资源管理器",false));
        Expect(DeniedTitle("权限管理 - 文件资源管理器",true));
        Expect(DeniedTitle("admin - File Explorer",true));
        Expect(DeniedTitle("文件资源管理器 - 终端",true));
        Expect(ViewKind(ViewApp.Paint,"Slider","缩放","ZoomSlider",false)=="zoom");
        Expect(ViewKind(ViewApp.Paint,"Slider","Opacity","ZoomSlider",true)==null);
        Expect(ViewKind(ViewApp.Paint,"Slider","Zoom","BrushSize",true)==null);
        Expect(ViewKind(ViewApp.Paint,"RadioButton","红色","",true)=="color");
        Expect(ViewKind(ViewApp.Paint,"Button","Pencil","",true)=="tool");
        Expect(ViewKind(ViewApp.Paint,"Button","Pencil","",false)==null);
        Expect(ViewKind(ViewApp.Note,"Button","加粗","",true)=="format");
        foreach(var label in new[]{"加粗(Ctrl+B)","斜体(Ctrl+I)","删除线(Ctrl+Shift+X)"}) Expect(ViewKind(ViewApp.Note,"Button",label,"",true)=="format");
        foreach(var label in new[]{"加粗(Ctrl+S)","斜体(Ctrl+B)","删除(Ctrl+Shift+X)"}) Expect(ViewKind(ViewApp.Note,"Button",label,"",true)==null);
        foreach(string bad in new[]{"File","SaveAs","Share","Submit","发送","保存","共享","提交"})
            Expect(ViewKind(ViewApp.Paint,"Slider","Zoom",bad,true)==null);
        Reject(delegate { CheckLabel("支付密码"); },"SENSITIVE");
        var zoom=new ViewBinding{Kind="zoom",Name="Zoom",Role="Slider"};
        Expect(zoom.Zoom(10,800,1,100,false) && zoom.Goals.Count==5 && !zoom.Goals.ContainsKey("100"));
        var item=new Json{{"name","Zoom"},{"role","Slider"},{"enabled",false},{"capabilities",new[]{"inspect"}}};
        zoom.Describe(item);
        Expect(!zoom.Public && !item.ContainsKey("options"));
        item["enabled"]=true;
        zoom.Describe(item);
        Expect(zoom.Public && (string)item["state"]=="100" && String.Join(",",(string[])item["capabilities"])=="inspect,view");
        Expect(String.Join(",",(string[])item["options"])=="50,75,125,150,200");
        var readback=new ViewBinding{Kind="zoom",Name="Zoom",Role="Slider",Public=true};
        Expect(readback.Zoom(10,800,1,125,false) && zoom.Reached(readback,"125") && !zoom.Reached(readback,"150"));
        readback.Parent="changed";
        Expect(!zoom.Reached(readback,"125"));
        var indexed=new ViewBinding();
        Expect(indexed.Zoom(0,255,1,100,false) && indexed.Goals.Count==2 && !indexed.Goals.ContainsKey("125"));
        Expect(!new ViewBinding().Zoom(0,10,1,2,true));
        Expect(!new ViewBinding().Zoom(0,10,1,double.NaN,false));
        Expect(!new ViewBinding().Zoom(0,10,5,1,false));
        Expect(!Slider(10).Goals.ContainsKey("up") && !Slider(0).Goals.ContainsKey("down"));
        int calls=0; double actual=3;
        var before=Slider(actual);
        before.Dispatch=v=>{calls++;actual=v;};
        Reject(delegate { ViewOnce(before,"125",delegate{},()=>Slider(actual)); },"CONTROL_DENIED");
        Reject(delegate { ViewOnce(before,"up",delegate{Guard(false,"TAKEOVER");},()=>Slider(actual)); },"TAKEOVER");
        Expect(calls==0);
        Expect(ViewOnce(before,"up",delegate{},()=>Slider(actual)).State=="4" && calls==1);
        Reject(delegate { ViewOnce(before,"down",delegate{},()=>Slider(3)); },"VERIFY_FAILED");
        Expect(calls==2);
        before.Dispatch=v=>{calls++;throw new InvalidOperationException();};
        Reject(delegate { ViewOnce(before,"up",delegate{},()=>Slider(4)); },"ACTION_FAILED");
        Expect(calls==3);
        var tool=new ViewBinding{Kind="tool",Public=true}; tool.Switch(true,true);
        Expect(tool.Goals.Count==0);
        var format=new ViewBinding{Kind="format",Public=true}; format.Switch(true,false);
        Expect(format.Goals.Count==1 && format.Goals.ContainsKey("off"));
        var off=new ViewBinding{Kind="format",Public=true}; off.Switch(false,false);
        format.Dispatch=v=>{calls++;Expect(v==0);};
        Expect(ViewOnce(format,"off",delegate{},()=>off).State=="off" && calls==4);
        Reject(delegate{ ViewControl(new Json{{"target",new Json()},{"identity","id"},{"stamp",new string('x',44)},{"value","save"}}); },"INVALID_REQUEST");
        var note=new ViewMap{App=ViewApp.Note}; Expect(!note.Blank());
        var paint=new ViewMap{App=ViewApp.Paint};
        paint.Observe(null,"Window","Paint","","root","","1",false,true);
        paint.Observe(null,"Window","Save As","","dialog","root","2",false,true);
        Expect(paint.App==ViewApp.None);
        var selected=new ViewBinding{Kind="color",Public=true}; selected.Switch(true,true);
        var color=new ViewBinding{Kind="color",Public=true}; color.Switch(false,true);
        color.Dispatch=v=>{calls++;Expect(v==1);};
        Expect(ViewOnce(color,"on",delegate{},()=>selected).State=="on" && calls==5);
        Reject(delegate { ViewOnce(selected,"off",delegate{},()=>color); },"CONTROL_DENIED");
        int reads=0;long ms=0;
        var delayed=ViewOnce(format,"off",delegate{},()=>StableFormat("off",()=>++reads==1?format:off,delegate{},()=>ms,()=>ms+=125,()=>reads==2?"transition":"ready"));
        Expect(delayed==off && reads==4 && calls==6);
        Reject(()=>StableFormat("off",()=>format,delegate{},()=>0,delegate{},()=>"a"),"READ_MISMATCH");
        Reject(()=>StableFormat("off",()=>off,delegate{},()=>4500,delegate{},()=>"a"),"READ_TIMEOUT");
        Reject(()=>StableFormat("off",()=>off,delegate{},()=>0,delegate{},()=> (++reads).ToString()),"READ_UNSTABLE");
        Reject(()=>StableFormat("off",()=>off,()=>Guard(false,"TAKEOVER"),()=>0,delegate{},()=>"a"),"TAKEOVER");
        int captures=0;
        Expect(StableFormat("off",delegate {Guard(++captures!=2,"PAINT_TEXT_REFRESH");return off;},delegate{},()=>0,delegate{},()=>"a")==off && captures==4);
        Reject(()=>StableFormat("off",delegate {Guard(false,"LABEL_CHANGED");return off;},delegate{},()=>0,delegate{},()=>"a"),"LABEL_CHANGED");
        captures=0;
        Expect(StableFormat("off",delegate {Guard(++captures>1,"PAINT_PENDING");return off;},delegate{},()=>0,delegate{},()=>"a")==off && captures==3);
        captures=0;
        Reject(()=>StableFormat("off",delegate {Guard(++captures<2,"PAINT_PENDING");return off;},delegate{},()=>0,delegate{},()=>"a"),"READ_MISMATCH");
        Reject(()=>StableFormat("off",delegate {Guard(false,"PAINT_PENDING");return off;},delegate{},()=>0,delegate{},()=>"a"),"READ_MISMATCH");
        captures=0;ms=0;
        Expect(StableFormat("off",delegate {Guard(++captures>4,"PAINT_PENDING");return off;},delegate{},()=>ms,()=>ms+=1000,()=>"a",()=>true)==off && captures==6);
        ms=0;Reject(()=>StableFormat("off",delegate {Guard(false,"PAINT_PENDING");return off;},delegate{},()=>ms,()=>ms+=2000,()=>"a",()=>true),"READ_TIMEOUT");
        Expect(calls==6);
        TaskTests();
        Console.WriteLine("P2.11: "+assertions+" isolated assertions passed");
    }
}
