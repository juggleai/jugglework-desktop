using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Automation;
using System.Web.Script.Serialization;
using Json=System.Collections.Generic.Dictionary<string,object>;

static partial class ReadOnly {
    const string RequestTitle="JWRequest · 本地工单草稿";

    static SelectionItemPattern SelectionOf(AutomationElement node) {
        return (SelectionItemPattern)node.GetCurrentPattern(SelectionItemPattern.Pattern);
    }

    // The collapsed drop-down has no visible list items. Address only the verified combo.
    static int CategoryIndex(AutomationElement combo,int? select=null) {
        var child=new IntPtr(combo.Current.NativeWindowHandle);
        IntPtr result;
        const uint CB_GETCURSEL=0x147, CB_SETCURSEL=0x14e;
        Guard(child!=IntPtr.Zero,"INVALID_COMBO");
        Guard(SendMessageTimeout(child,select.HasValue?CB_SETCURSEL:CB_GETCURSEL,
            new IntPtr(select.GetValueOrDefault()),IntPtr.Zero,0x23,500,out result)!=IntPtr.Zero &&
            (result==IntPtr.Zero || result==new IntPtr(1)),"INVALID_CATEGORY");
        return result.ToInt32();
    }

    static Json RequestState(IntPtr h,Json target,JavaScriptSerializer json,Json action) {
        DraftWindow(h,target,"JWRequest",RequestTitle);
        controlStage="TREE_FAILED";
        var locator=new SafeLocator(h,(int)target["pid"]);
        var root=AutomationElement.FromHandle(h);
        var rootId=locator.Check(root,ControlType.Window,true);
        Guard(root.Current.NativeWindowHandle==h.ToInt32() && root.Current.Name==RequestTitle,"WINDOW_DENIED");
        var tabs=locator.Unique(root,ControlType.Tab);
        var tabsId=locator.Check(tabs,ControlType.Tab,true);
        var edit=locator.Unique(tabs,ControlType.TabItem,"编辑");
        var preview=locator.Unique(tabs,ControlType.TabItem,"摘要");
        bool editing=SelectionOf(edit).Current.IsSelected;
        Guard(editing!=SelectionOf(preview).Current.IsSelected,"INVALID_TAB");
        var fields=new List<Json>();
        var ids=new HashSet<string>{rootId,tabsId};
        Action<string,AutomationElement,ControlType> bind=(key,node,role)=>{
            var id=locator.Check(node,role,action!=null);
            Guard(ids.Add(id),"DUPLICATE_ID");
            fields.Add(new Json{{"key",key},{"role",role.ProgrammaticName.Split('.').Last()},
                {"identity",id},{"enabled",node.Current.IsEnabled}});
        };
        AutomationElement combo=null,normal=null,urgent=null;
        string category,urgency,summary="",outputId=null;
        if(editing) {
            combo=locator.Unique(tabs,ControlType.ComboBox,null,TreeScope.Descendants);
            normal=locator.Unique(tabs,ControlType.RadioButton,"普通",TreeScope.Descendants);
            urgent=locator.Unique(tabs,ControlType.RadioButton,"紧急",TreeScope.Descendants);
            bind("category",combo,ControlType.ComboBox);
            bind("普通",normal,ControlType.RadioButton);
            bind("紧急",urgent,ControlType.RadioButton);
            category=CategoryIndex(combo)==0?"设备":"软件";
            bool first=SelectionOf(normal).Current.IsSelected;
            Guard(first!=SelectionOf(urgent).Current.IsSelected,"INVALID_URGENCY");
            urgency=first?"普通":"紧急";
        } else {
            var output=locator.Unique(tabs,ControlType.Text,null,TreeScope.Descendants);
            outputId=locator.Check(output,ControlType.Text,true);
            summary=output.Current.Name;
            category=summary.StartsWith("设备",StringComparison.Ordinal)?"设备":"软件";
            urgency=summary.EndsWith("普通",StringComparison.Ordinal)?"普通":"紧急";
            Guard(summary==category+" · "+urgency,"INVALID_SUMMARY");
        }
        bind("编辑",edit,ControlType.TabItem);
        bind("摘要",preview,ControlType.TabItem);
        var result=new Json{{"category",category},{"urgency",urgency},{"tab",editing?"编辑":"摘要"},
            {"summary",summary},{"fields",fields}};
        var material=new object[]{target["hwnd"],target["pid"],target["start"],target["app"],target["title"],
            rootId,tabsId,outputId,result};
        using(var hash=SHA256.Create()) result["stamp"]=Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(json.Serialize(material))));
        DraftWindow(h,target,"JWRequest",RequestTitle);
        if(action==null) return result;
        Guard(result["stamp"].Equals(action["stamp"]),"STALE_STAMP");
        string op=(string)action["op"],value=(string)action["value"];
        Guard(op=="tab" || editing,"NOT_EDITING");
        controlStage="ACTION_FAILED";
        Guard(SelectionOf(edit).Current.IsSelected==editing,"STATE_CHANGED");
        if(op=="category") {
            locator.Check(combo,ControlType.ComboBox,true);
            int index=value=="设备"?0:1;
            Guard(CategoryIndex(combo,index)==index,"CATEGORY_FAILED");
        } else if(op=="urgency") SelectionOf(value=="普通"?normal:urgent).Select();
        else SelectionOf(value=="编辑"?edit:preview).Select();
        return new Json{{"ok",true}};
    }

    static Json RequestForm(Json request,JavaScriptSerializer json) {
        var target=(Json)request["target"];
        var h=new IntPtr(long.Parse((string)target["hwnd"]));
        var op=(string)request["op"];
        if(op=="observe") {
            Guard(request.Keys.All(k=>k=="op" || k=="target" || k=="image"),"INVALID_REQUEST");
            bool image=request.ContainsKey("image") && (bool)request["image"];
            var result=RequestState(h,target,json,null);
            if(image) {
                int width,height;
                var pixels=Host.Capture(h,out width,out height);
                Guard(result["stamp"].Equals(RequestState(h,target,json,null)["stamp"]),"STATE_CHANGED");
                AddImage(result,pixels,width,height);
            }
            return result;
        }
        Guard(request.Count==4 && request["stamp"] is string,"INVALID_REQUEST");
        var value=(string)request["value"];
        Guard((op=="category" && (value=="设备" || value=="软件")) ||
            (op=="urgency" && (value=="普通" || value=="紧急")) ||
            (op=="tab" && (value=="编辑" || value=="摘要")),"INVALID_REQUEST");
        return RequestState(h,target,json,request);
    }
}
