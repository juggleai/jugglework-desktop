using System;
using System.IO;
using Json=System.Collections.Generic.Dictionary<string,object>;

// Compile alongside the host sources with /main:ReadOnly. No live window API calls.
static partial class ReadOnly {
    static void DesktopExpect(bool value) {
        if(!value) throw new Exception("Desktop assertion failed");
    }
    static void DesktopReject(Action run,string stage=null) {
        try { run(); } catch(InvalidOperationException) {
            if(stage!=null) DesktopExpect(controlStage==stage);
            return;
        }
        throw new Exception("Unexpected desktop approval");
    }
    static DesktopSource PackageFixture(string name,string relative,int version) {
        string full=name+"_"+version+".0.0.0_arm64__8wekyb3d8bbwe";
        string root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"WindowsApps",full);
        return new DesktopSource {Root=root,Full=full,Family=name+"_8wekyb3d8bbwe",
            Publisher=DesktopPublisher,PathName=Path.Combine(root,relative)};
    }
    static void Main() {
        // Smoke-test the native process and final-path queries only on this test runner.
        using(var self=System.Diagnostics.Process.GetCurrentProcess()) {
            string start=self.StartTime.ToFileTimeUtc().ToString(System.Globalization.CultureInfo.InvariantCulture);
            var runner=DesktopProcess(self.Id,start);
            CheckDesktopFile(runner.PathName);
            DesktopReject(()=>BindDesktop(runner,"Notepad",null));
            DesktopReject(()=>DesktopProcess(self.Id,"0"));
        }
        var note=PackageFixture("Microsoft.WindowsNotepad",@"Notepad\Notepad.exe",1);
        var first=BindDesktop(note,"Notepad",null);
        DesktopExpect(first.Persistent && first.App=="Notepad" && first.Identity.Length==64);
        note.PathName=note.PathName.ToLowerInvariant();
        DesktopExpect(first.Identity==BindDesktop(note,"Notepad",null).Identity);
        var update=BindDesktop(PackageFixture("Microsoft.WindowsNotepad",@"Notepad\Notepad.exe",2),"Notepad",null);
        DesktopExpect(update.Identity!=first.Identity);
        DesktopReject(()=>BindDesktop(note,"#32770",null));
        note.Publisher="Other";
        DesktopReject(()=>BindDesktop(note,"Notepad",null));
        note.Publisher=DesktopPublisher;
        note.PathName=Path.Combine(note.Root,"Other","Notepad.exe");
        DesktopReject(()=>BindDesktop(note,"Notepad",null));
        note.Root=@"C:\Users\Public\WindowsApps\"+note.Full;
        note.PathName=Path.Combine(note.Root,@"Notepad\Notepad.exe");
        DesktopReject(()=>BindDesktop(note,"Notepad",null));
        var paint=PackageFixture("Microsoft.Paint",@"PaintApp\mspaint.exe",1);
        DesktopExpect(BindDesktop(paint,"MSPaintApp",null).App=="Paint");
        paint.Family="Microsoft.WindowsNotepad_8wekyb3d8bbwe";
        DesktopReject(()=>BindDesktop(paint,"MSPaintApp",null));
        var legacy=new DesktopSource {PathName=Path.Combine(Environment.SystemDirectory,"notepad.exe")};
        DesktopExpect(!BindDesktop(legacy,"Notepad",null).Persistent);
        legacy.PathName=@"C:\Users\Public\notepad.exe";
        DesktopReject(()=>BindDesktop(legacy,"Notepad",null));
        var calc=PackageFixture("Microsoft.WindowsCalculator","CalculatorApp.exe",1);
        var host=new DesktopSource {PathName=Path.Combine(Environment.SystemDirectory,"ApplicationFrameHost.exe")};
        DesktopExpect(BindDesktop(calc,"ApplicationFrameWindow",host).App=="Calculator");
        host.PathName=@"C:\Temp\ApplicationFrameHost.exe";
        DesktopReject(()=>BindDesktop(calc,"ApplicationFrameWindow",host));
        DesktopReject(()=>BindDesktop(new DesktopSource {PathName=Path.Combine(Environment.SystemDirectory,"Calculator.exe")},"Calculator",null));

        var target=new Json {{"hwnd","42"},{"pid",1},{"start","123"},{"app","Notepad"},{"title","test"}};
        var sample=new NoteIdentity();
        sample.Add("Document","1:2:3.4",null,true);
        sample.Add("TabItem","1:0:5.6","True",true);
        first.DocumentKey=sample.Key(target);
        var nodes=new System.Collections.Generic.List<TaskNode>();
        var doc=new TaskNode{Role="Document",Id="1:2:3.4",Enabled=true,Visible=true,Area=true};
        var tab=new TaskNode{Role="TabItem",Id="1:0:5.6",Enabled=true,Visible=true,Area=true,Selected="True"};
        Action check=()=>CheckTaskDocument(target,nodes,first.DocumentKey);
        nodes.Add(tab);
        DesktopReject(check,"DOCUMENT_UNAVAILABLE");
        nodes.Add(doc);
        check();
        doc.Id="1:2:3.7";
        DesktopReject(check,"DOCUMENT_MISMATCH");
        doc.Id="1:2:3.4";
        tab.Id="1:0:5.8";
        DesktopReject(check,"DOCUMENT_MISMATCH");
        tab.Id="1:0:5.6";
        foreach(string state in new[]{"False","",null}) {
            tab.Selected=state;
            DesktopReject(check,"DOCUMENT_UNAVAILABLE");
        }
        tab.Selected="True";
        nodes.Add(new TaskNode{Id="other",Role="TabItem",Selected="True",Enabled=true,Visible=true,Area=true});
        DesktopReject(check,"DOCUMENT_UNAVAILABLE");
        nodes[2].Selected="False";
        check();
        nodes[2].Role="Document";
        DesktopReject(check,"DOCUMENT_UNAVAILABLE");
        var changed=BindDesktop(PackageFixture("Microsoft.WindowsNotepad",@"Notepad\Notepad.exe",1),"Notepad",null);
        changed.DocumentKey=new string('a',64);
        var request=new Json {{"target",target}};
        int reads=0,calls=0;
        var active=IntPtr.Zero;
        Func<IntPtr,Json,DesktopBinding> observe=(h,t)=>{
            DesktopExpect(h.ToInt64()==42 && t==target); reads++; return first;
        };
        Func<IntPtr,bool> focus=h=>{ DesktopExpect(h.ToInt64()==42); calls++; active=h; return true; };
        uint input=uint.MaxValue;
        Func<uint> clock=()=>input;
        Func<Json> activate=()=>DesktopCommand(request,true,observe,()=>active,focus,clock);
        var answer=DesktopCommand(request,false,observe,()=>{throw new Exception();},focus,clock);
        DesktopExpect(reads==2 && calls==0 && answer.Count==6 && true.Equals(answer["ok"]) && true.Equals(answer["persistent"]));
        DesktopExpect(answer["documentKey"].Equals(first.DocumentKey));
        reads=0;
        DesktopReject(()=>DesktopCommand(request,false,(h,t)=>++reads==1?first:changed,()=>active,focus,clock),"DOCUMENT_MISMATCH");
        DesktopExpect(answer["inputEpoch"].Equals("4294967295"));
        DesktopReject(()=>DesktopCommand(request,false,observe,()=>active,focus,()=>input--),"TAKEOVER");
        input=uint.MaxValue;
        request["identity"]=answer["identity"];
        request["inputEpoch"]=answer["inputEpoch"];
        DesktopReject(()=>activate(),"INVALID_REQUEST");
        foreach(object bad in new object[]{null,1,"",new string('a',63),new string('x',64)}) {
            request["documentKey"]=bad;
            DesktopReject(()=>activate(),"INVALID_REQUEST");
        }
        request["documentKey"]=changed.DocumentKey;
        DesktopReject(()=>activate(),"DOCUMENT_MISMATCH");
        request["documentKey"]=answer["documentKey"];
        request.Remove("inputEpoch");
        DesktopReject(()=>activate(),"INVALID_REQUEST");
        foreach(object bad in new object[]{null,42,"","01","-1"," 1","+1","4294967296"}) {
            request["inputEpoch"]=bad;
            DesktopReject(()=>activate(),"INVALID_REQUEST");
        }
        request["inputEpoch"]=answer["inputEpoch"];
        request.Remove("identity");
        DesktopReject(()=>activate(),"INVALID_REQUEST");
        request["identity"]=update.Identity;
        DesktopReject(()=>activate(),"IDENTITY_MISMATCH");
        request["identity"]=answer["identity"];
        input=0;
        DesktopReject(()=>activate(),"TAKEOVER");
        input=uint.MaxValue;
        DesktopReject(()=>DesktopCommand(request,true,observe,()=>{input=0;return active;},focus,clock),"TAKEOVER");
        DesktopExpect(calls==0);
        input=uint.MaxValue;
        DesktopReject(()=>DesktopCommand(request,true,observe,()=>active,h=>false,clock),"FOCUS_FAILED");
        DesktopReject(()=>DesktopCommand(request,true,observe,()=>active,h=>true,clock),"FOCUS_FAILED");
        reads=0;
        DesktopReject(()=>DesktopCommand(request,true,(h,t)=>++reads==1?first:update,()=>active,focus,clock),"IDENTITY_MISMATCH");
        DesktopExpect(calls==1 && reads==2);
        reads=0;
        DesktopReject(()=>DesktopCommand(request,true,(h,t)=>{
            if(++reads==2) throw new InvalidOperationException("stale"); return first;
        },()=>active,focus,clock));
        DesktopExpect(activate()["inputEpoch"].Equals(answer["inputEpoch"]));
        reads=0;
        DesktopReject(()=>DesktopCommand(request,true,(h,t)=>{
            if(++reads==2) input=0; return first;
        },()=>active,focus,clock),"TAKEOVER");
        DesktopExpect(calls==1);
        active=IntPtr.Zero;
        input=uint.MaxValue;
        reads=0;
        DesktopReject(()=>DesktopCommand(request,true,observe,()=>active,h=>{input=0;return focus(h);},clock),"TAKEOVER");
        DesktopExpect(calls==2 && reads==1);
        active=IntPtr.Zero;
        request["inputEpoch"]="0";
        var result=activate();
        DesktopExpect(result["documentKey"].Equals(first.DocumentKey));
        DesktopExpect(result["identity"].Equals(first.Identity) && result["inputEpoch"].Equals("0") && calls==3);
        active=IntPtr.Zero;
        reads=0;
        DesktopReject(()=>DesktopCommand(request,true,(h,t)=>++reads==1?first:changed,()=>active,focus,clock),"DOCUMENT_MISMATCH");
        DesktopExpect(calls==4);
        foreach(string app in new[]{"Paint","Calculator"}) {
            target["app"]=app;
            var other=new DesktopBinding{App=app,Identity=first.Identity};
            Func<Json> run=()=>DesktopCommand(request,true,(h,t)=>other,()=>active,focus,clock);
            request["documentKey"]=first.DocumentKey;
            DesktopReject(()=>run(),"INVALID_REQUEST");
            request.Remove("documentKey");
            DesktopExpect(run().Count==5);
        }
        Console.WriteLine("Desktop isolated tests passed");
    }
}
