using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Web.Script.Serialization;
using Json=System.Collections.Generic.Dictionary<string,object>;

static partial class ReadOnly {
    // Scope every lookup to one verified window or one verified container.
    sealed class SafeLocator {
        readonly IntPtr window;
        readonly int pid;
        internal SafeLocator(IntPtr h,int owner) { window=h; pid=owner; }
        internal string Check(AutomationElement node,ControlType role,bool requireEnabled) {
            var c=node.Current;
            var r=c.BoundingRectangle;
            Guard(c.ProcessId==pid && c.ControlType==role && !c.IsPassword && !c.IsOffscreen &&
                r.Width>0 && r.Height>0 && (!requireEnabled || c.IsEnabled),"UNSAFE_ELEMENT");
            int owner;
            var child=new IntPtr(c.NativeWindowHandle);
            if(child!=IntPtr.Zero) Guard(GetAncestor(child,2)==window && IsWindowVisible(child) &&
                GetWindowThreadProcessId(child,out owner)!=0 && owner==pid && (!requireEnabled || IsWindowEnabled(child)),"FOREIGN_ELEMENT");
            var id=node.GetRuntimeId();
            Guard(id!=null && id.Length>0,"NO_IDENTITY");
            return pid+":"+child+":"+String.Join(".",id);
        }
        internal AutomationElement Unique(AutomationElement parent,ControlType role,string name=null,TreeScope scope=TreeScope.Children) {
            var nodes=parent.FindAll(scope,new PropertyCondition(AutomationElement.ControlTypeProperty,role));
            var matches=nodes.Cast<AutomationElement>().Where(e=>name==null || (role==ControlType.Text ? e.Current.Name.StartsWith(name,StringComparison.Ordinal) : e.Current.Name==name)).ToArray();
            Guard(matches.Length==1,"AMBIGUOUS_"+role.ProgrammaticName);
            Check(matches[0],role,false);
            return matches[0];
        }
    }

    static void DraftWindow(IntPtr h,Json target,string app,string title) {
        controlStage="STALE_TARGET";
        Guard(target.Count==5 && (string)target["app"]==app && (string)target["title"]==title,"APP_DENIED");
        Verify(h,target);
        var cls=new StringBuilder(256);
        Guard(IsWindowEnabled(h) && GetClassName(h,cls,cls.Capacity)>0 && cls.ToString().StartsWith("WindowsForms10.Window.",StringComparison.Ordinal),"WINDOW_DENIED");
        int size=32768;
        var path=new StringBuilder(size);
        var p=OpenProcess(0x1000,false,(int)target["pid"]);
        Guard(p!=IntPtr.Zero,"APP_DENIED");
        try {
            Guard(QueryFullProcessImageName(p,0,path,ref size) && String.Equals(path.ToString(),
                Path.Combine(AppDomain.CurrentDomain.BaseDirectory,app+".exe"),StringComparison.OrdinalIgnoreCase),"PATH_DENIED");
        } finally { CloseHandle(p); }
    }

    const string ValidTitle=@"\A[一-龥]{1,32}\z";
    static Json ChecklistState(IntPtr h,Json target,JavaScriptSerializer json,Json action) {
        DraftWindow(h,target,"JWChecklist","JWChecklist · 本地清单预览");
        controlStage="TREE_FAILED";
        var locator=new SafeLocator(h,(int)target["pid"]);
        var root=AutomationElement.FromHandle(h);
        var rootId=locator.Check(root,ControlType.Window,true);
        Guard(root.Current.NativeWindowHandle==h.ToInt32() && root.Current.Name==(string)target["title"],"WINDOW_DENIED");
        var edit=locator.Unique(root,ControlType.Edit);
        var box=locator.Unique(root,ControlType.CheckBox,"标记");
        var list=locator.Unique(root,ControlType.List);
        var normal=locator.Unique(list,ControlType.ListItem,"普通");
        var important=locator.Unique(list,ControlType.ListItem,"重要");
        var button=locator.Unique(root,ControlType.Button,"生成预览");
        var output=locator.Unique(root,ControlType.Text,"预览：");
        var fields=new List<Json>();
        var nodes=new[]{edit,box,normal,important,button};
        var roles=new[]{ControlType.Edit,ControlType.CheckBox,ControlType.ListItem,ControlType.ListItem,ControlType.Button};
        var keys=new[]{"title","star","普通","重要","preview"};
        var ids=new HashSet<string>();
        for(int i=0;i<nodes.Length;i++) {
            var id=locator.Check(nodes[i],roles[i],action!=null);
            Guard(ids.Add(id),"DUPLICATE_ID");
            fields.Add(new Json{{"key",keys[i]},{"role",roles[i].ProgrammaticName.Split('.').Last()},{"identity",id},
                {"enabled",nodes[i].Current.IsEnabled && (i<2 || i>3 || list.Current.IsEnabled)}});
        }
        controlStage="VALUE_FAILED";
        var value=(ValuePattern)edit.GetCurrentPattern(ValuePattern.Pattern);
        var title=value.Current.Value;
        var toggle=(TogglePattern)box.GetCurrentPattern(TogglePattern.Pattern);
        var state=toggle.Current.ToggleState;
        Guard(state==ToggleState.On || state==ToggleState.Off,"INVALID_TOGGLE");
        bool star=state==ToggleState.On;
        var first=(SelectionItemPattern)normal.GetCurrentPattern(SelectionItemPattern.Pattern);
        var second=(SelectionItemPattern)important.GetCurrentPattern(SelectionItemPattern.Pattern);
        bool selected=second.Current.IsSelected;
        Guard(first.Current.IsSelected!=selected,"INVALID_SELECTION");
        string priority=selected?"重要":"普通";
        string preview=output.Current.Name;
        var expected=title+" · "+priority+" · "+(star?"已标记":"未标记");
        Guard(preview.StartsWith("预览：",StringComparison.Ordinal),"INVALID_PREVIEW");
        preview=preview.Substring(3);
        Guard(preview=="" || preview==expected,"INVALID_PREVIEW");
        var result=new Json{{"fields",fields},{"title",title},{"star",star},{"priority",priority},{"preview",preview}};
        var material=new object[]{target["hwnd"],target["pid"],target["start"],target["app"],target["title"],rootId,
            locator.Check(list,ControlType.List,action!=null),list.Current.IsEnabled,locator.Check(output,ControlType.Text,true),value.Current.IsReadOnly,result};
        using(var hash=SHA256.Create()) result["stamp"]=Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(json.Serialize(material))));
        DraftWindow(h,target,"JWChecklist","JWChecklist · 本地清单预览");
        if(action==null) return result;
        Guard(result["stamp"].Equals(action["stamp"]),"STALE_STAMP");
        Guard(preview=="" && !value.Current.IsReadOnly,"LOCKED");
        controlStage="ACTION_FAILED";
        switch((string)action["op"]) {
            case "fill":
                Guard(title=="" && value.Current.Value=="","NOT_EMPTY");
                value.SetValue((string)action["text"]); break;
            case "toggle":
                Guard(!star && toggle.Current.ToggleState==ToggleState.Off,"ALREADY_MARKED");
                toggle.Toggle(); break;
            case "select":
                ((string)action["priority"]=="普通"?first:second).Select(); break;
            case "preview":
                Guard(Regex.IsMatch(title,ValidTitle),"INVALID_TITLE");
                ((InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern)).Invoke(); break;
            default: throw new InvalidDataException();
        }
        return new Json{{"ok",true}};
    }

    static Json Checklist(Json request,JavaScriptSerializer json) {
        var target=(Json)request["target"];
        var h=new IntPtr(long.Parse((string)target["hwnd"]));
        string op=(string)request["op"];
        if(op=="observe") {
            bool image=request.ContainsKey("image") && (bool)request["image"];
            Guard(request.Keys.All(k=>k=="op" || k=="target" || k=="image"),"INVALID_REQUEST");
            var result=ChecklistState(h,target,json,null);
            if(image) {
                int width,height;
                var pixels=Host.Capture(h,out width,out height);
                Guard(result["stamp"].Equals(ChecklistState(h,target,json,null)["stamp"]),"STATE_CHANGED");
                AddImage(result,pixels,width,height);
            }
            return result;
        }
        Guard(request["stamp"] is string && request.Count==((op=="fill" || op=="select")?4:3),"INVALID_REQUEST");
        switch(op) {
            case "fill": Guard(Regex.IsMatch((string)request["text"],ValidTitle),"INVALID_TEXT"); break;
            case "select": Guard((string)request["priority"]=="普通" || (string)request["priority"]=="重要","INVALID_PRIORITY"); break;
            case "toggle": case "preview": break;
            default: throw new InvalidDataException();
        }
        return ChecklistState(h,target,json,request);
    }
}
