// Shared structural checks. No pattern invocation.
using System.Linq;
using Json=System.Collections.Generic.Dictionary<string,object>;
using System.Windows.Automation;
static partial class ReadOnly {
    static string ZoomRole(string role){
        switch(role){
            case "Pane":case "Window":case "ToolTip":case "Text":case "Group":case "Custom":case "Slider":case "ScrollBar":case "Button":case "Edit":case "Image":case "ListItem":case "StatusBar":case "ComboBox":return role;
            default:return "Other";
        }
    }
    static Json[] ZoomShape(TaskNode[] diff,TaskNode[] all,bool inspect){
        return diff.Take(12).Select(n=>{
            int parent=System.Array.FindIndex(diff,p=>p.Id==n.Parent);
            var owner=all.FirstOrDefault(p=>p.Id==n.Parent);
            var info=new Json{{"role",ZoomRole(n.Role)},{"parent",parent},{"owner",ZoomRole(owner==null?null:owner.Role)},{"passive",n.Passive},{"tip",n.HoverVerified},{"enabled",n.Enabled},{"status",n.InStatus},{"leaf",!all.Any(p=>p.Parent==n.Id)}};
            if(inspect && n.Source!=null)try{
                var c=n.Source.Current;
                if(!c.IsPassword && ViewIdentity(n.Source)==n.Id){
                    var modes=n.Source.GetSupportedPatterns().Select(p=>p.Id).ToArray();
                    info["focusable"]=c.IsKeyboardFocusable;info["focused"]=c.HasKeyboardFocus;
                    info["patterns"]=modes.Take(12).Select(m=>m>=10000 && m<=10034?m:0).ToArray();
                    info["partial"]=modes.Length>12;
                }
            }catch(System.Exception){info["unavailable"]=true;}
            return info;
        }).ToArray();
    }
    static Json ZoomEvidence(TaskNode[] before,TaskNode[] after,string id){
        var old=before.ToDictionary(n=>n.Id);var live=after.ToDictionary(n=>n.Id);
        var plus=after.Where(n=>!old.ContainsKey(n.Id)).ToArray();var minus=before.Where(n=>!live.ContainsKey(n.Id)).ToArray();
        var zoom=after.FirstOrDefault(n=>n.Id==id && n.Role=="Slider" && n.Name=="缩放");
        var pen=after.FirstOrDefault(n=>n.Role=="Button" && n.Name=="铅笔");
        return new Json{{"added",NodeCounts(plus,n=>false)},{"removed",NodeCounts(minus,n=>false)},
            {"zoom",zoom==null?"unknown":zoom.Range=="101"?"101":zoom.Range=="100"?"100":"other"},
            {"pencil",pen==null?"unknown":pen.Toggle=="On"?"on":pen.Toggle=="Off"?"off":"unknown"},
            {"barChanges",after.Count(n=>n.Role=="ScrollBar" && old.ContainsKey(n.Id) && old[n.Id].Range!=n.Range)},
            {"plus",ZoomShape(plus,after,true)},{"minus",ZoomShape(minus,before,false)}};
    }
    static string ZoomChange(TaskNode[] before,TaskNode[] after,string id){
        var old=before.ToDictionary(n=>n.Id);var live=after.ToDictionary(n=>n.Id);
        var removed=before.Where(n=>!live.ContainsKey(n.Id)).ToArray();
        if(removed.Length!=0 && (!HoverChain(removed) || !removed.All(n=>n.HoverVerified)))return "IDENTITY";
        var added=after.Where(n=>!old.ContainsKey(n.Id)).ToArray();
        // Only a complete, independently verified replacement under the same retained window.
        if(added.Length>1){
            if(removed.Length!=5 || !HoverChain(added))return "COUNT";
            var owner=removed[0].Parent;
            if(string.IsNullOrEmpty(owner) || added[0].Parent!=owner || !old.ContainsKey(owner) || !live.ContainsKey(owner) ||
               old[owner].Role!="Window" || live[owner].Role!="Window")return "BINDING";
            var root=old[owner].PaintRoot;
            if(root==System.IntPtr.Zero || live[owner].PaintRoot!=root ||
               removed.Concat(added).Any(n=>!n.HoverVerified || n.PaintRoot!=root || n.InStatus || !n.Enabled))return "ACCESS";
        } else foreach(var n in added){
            if(n.Role!="Text" || !n.Passive || n.InStatus || !old.ContainsKey(n.Parent) || old[n.Parent].Role!="Custom" || after.Any(p=>p.Parent==n.Id))return "ADDED";
        }
        var retained=after.Where(n=>old.ContainsKey(n.Id)).ToArray();
        if(!before.Where(n=>live.ContainsKey(n.Id)).Select(n=>n.Id).SequenceEqual(retained.Select(n=>n.Id)))return "IDENTITY";
        int bars=0;bool zoomed=false,pencil=false;
        foreach(var y in retained){
            var x=old[y.Id];
            if(x.HoverVerified!=y.HoverVerified)return "ACCESS";
            if(x.Role=="Button" && x.Name=="铅笔" && x.Toggle=="On")pencil=true;
            if(x.Range!=y.Range){
                if(x.Id==id && x.Role=="Slider" && x.Name=="缩放" && x.Range=="100" && y.Range=="101")zoomed=true;
                else if(x.Role!="ScrollBar" || x.InStatus || ++bars>1 || !FiniteRange(x.Range) || !FiniteRange(y.Range))return "RANGE";
            }
            if(x.Toggle!=y.Toggle || x.Selected!=y.Selected || x.Expand!=y.Expand)return "TOGGLE";
            var diff=HoverCompare(new[]{x},new[]{y});
            if(diff!="MATCH" && diff!="STATE")return diff=="IDENTITY_OR_ORDER"?"IDENTITY":diff;
        }
        return zoomed && pencil?"READY":"UNRELATED";
    }
    static bool FiniteRange(string s){
        double v;return double.TryParse(s,System.Globalization.NumberStyles.Float,System.Globalization.CultureInfo.InvariantCulture,out v) && !double.IsNaN(v) && !double.IsInfinity(v);
    }
    static string HoverCompare(TaskNode[] baseline,TaskNode[] current){
        if(baseline.Length!=current.Length)return "COUNT";
        for(int i=0;i<baseline.Length;i++){
            var a=baseline[i];var b=current[i];
            if(a.Id!=b.Id)return "IDENTITY_OR_ORDER";
            if(a.Parent!=b.Parent || a.Role!=b.Role || a.Aid!=b.Aid || a.PaintRoot!=b.PaintRoot)return "BINDING";
            if(a.Name!=b.Name)return "NAME";
            if(a.Enabled!=b.Enabled || a.Passive!=b.Passive || a.InStatus!=b.InStatus)return "ACCESS";
            if(a.Hidden!=b.Hidden || a.Area!=b.Area || a.Visible!=b.Visible)return "VISIBILITY";
            if(a.Toggle!=b.Toggle || a.Selected!=b.Selected || a.Range!=b.Range || a.Expand!=b.Expand)return "STATE";
        }
        return "MATCH";
    }
    static bool HoverChain(TaskNode[] nodes){
        return nodes.Select(n=>n.Role).SequenceEqual(new[]{"Pane","Pane","Window","ToolTip","Text"}) &&
            nodes.Select(n=>n.Id).Distinct().Count()==5 && Enumerable.Range(1,4).All(i=>nodes[i].Parent==nodes[i-1].Id);
    }
    static bool HoverModes(string role,params int[] modes) {
        int scroll=ScrollItemPattern.Pattern.Id;
        if(role=="Pane")return modes.Length==0;
        if(role=="Window" || role=="ToolTip")return modes.Length==1 && modes[0]==scroll;
        return role=="Text" && modes.Length==2 && modes.Contains(scroll) && modes.Contains(TextPattern.Pattern.Id);
    }
}
