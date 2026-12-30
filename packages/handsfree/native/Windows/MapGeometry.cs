using System;
using System.Runtime.InteropServices;
using System.Windows.Automation;

static partial class ReadOnly {
    static string MapAwareness(IntPtr h) {
        try {
            if(h!=IntPtr.Zero) switch(MapNative.GetAwarenessFromDpiAwarenessContext(MapNative.GetWindowDpiAwarenessContext(h))) {
                case 0: return "unaware";
                case 1: return "system";
                case 2: return "per-monitor";
            }
        } catch(EntryPointNotFoundException) {}
        return "unknown";
    }

    static class MapNative {
        [DllImport("user32")] internal static extern IntPtr MonitorFromWindow(IntPtr h,int flags);
        [DllImport("shcore")] internal static extern int GetDpiForMonitor(IntPtr m,int type,out uint x,out uint y);
        [DllImport("user32",CharSet=CharSet.Unicode)] internal static extern int GetClassName(IntPtr h,System.Text.StringBuilder name,int size);
        [DllImport("user32")] internal static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h);
        [DllImport("user32")] internal static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
        [DllImport("user32")] internal static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32")] internal static extern IntPtr GetAncestor(IntPtr h,int flag);
        [DllImport("user32")] internal static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
        [DllImport("user32")] internal static extern bool GetClientRect(IntPtr h,out Box box);
        [DllImport("user32")] internal static extern bool ClientToScreen(IntPtr h,ref System.Drawing.Point p);
        [DllImport("user32",CharSet=CharSet.Unicode)] internal static extern IntPtr FindWindowEx(IntPtr h,IntPtr after,string cls,string text);
        [DllImport("user32")] internal static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,int msg,IntPtr w,IntPtr l,int flags,int timeout,out IntPtr value);
        internal static int Query(IntPtr h,int msg) {
            IntPtr value;
            return SendMessageTimeout(h,msg,IntPtr.Zero,IntPtr.Zero,0x22,150,out value)==IntPtr.Zero ? -1 : value.ToInt32();
        }
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Box {
        internal int l,t,r,b;
        internal Box(int x,int y,int right,int bottom) { l=x;t=y;r=right;b=bottom; }
        internal int W { get { return checked(r-l); } }
        internal int H { get { return checked(b-t); } }
    }
    static Box MapClient(IntPtr h) {
        Box size; var p=new System.Drawing.Point();
        if(!MapNative.GetClientRect(h,out size) || !MapNative.ClientToScreen(h,ref p)) throw new InvalidOperationException();
        return new Box(p.X,p.Y,checked(p.X+size.W),checked(p.Y+size.H));
    }

    // Compare the same client in PMv2 and target units. Never run UIA under
    // the temporary context, or scale the absolute desktop origin.
    static Box MapLogicalClient(IntPtr h) {
        IntPtr old=MapNative.SetThreadDpiAwarenessContext(MapNative.GetWindowDpiAwarenessContext(h));
        if(old==IntPtr.Zero) throw new InvalidOperationException();
        try { return MapClient(h); }
        finally { if(MapNative.SetThreadDpiAwarenessContext(old)==IntPtr.Zero) throw new InvalidOperationException(); }
    }
    static int MapEdge(int offset,int dpi) {
        return checked((int)Math.Round((double)offset*dpi/96,MidpointRounding.AwayFromZero));
    }
    // A full-width uniform list has an independent native row pitch. For a
    // standard single top strip the selected page begins one inset below the
    // tab bottom. Compare both hypotheses; reject ambiguous or clipped items.
    static string MapFit(Box physical,Box logical,int dpi,bool tab,int metric,ref Box item) {
        if(dpi<96 || dpi>768 || logical.W<=0 || logical.H<=0 || metric<=0 ||
           Math.Abs(physical.W-MapEdge(logical.W,dpi))>1 || Math.Abs(physical.H-MapEdge(logical.H,dpi))>1 ||
           item.W<=0 || item.H<=0 || item.l<physical.l || item.t<physical.t || item.r>physical.r || item.b>physical.b) return "uncertain";
        int x=item.l-physical.l,y=item.t-physical.t,r=item.r-physical.l,b=item.b-physical.t;
        bool raw,scaled;
        if(tab) {
            raw=y==2 && x>=y && b+y==metric && item.H>4;
            scaled=y==MapEdge(2,dpi) && x>=y && Math.Abs(b-MapEdge(metric-2,dpi))<=1 && item.H>4;
        } else {
            if(x!=0 || metric>logical.H) return "uncertain";
            raw=r==logical.W && item.H==metric && y%metric==0;
            int row=(int)Math.Round(y*96.0/dpi/metric);
            scaled=r==physical.W && y==MapEdge(row*metric,dpi) && b==MapEdge((row+1)*metric,dpi);
        }
        if(scaled && (!raw || dpi==96)) return "verified";
        if(!raw || scaled || dpi==96 || r>logical.W || b>logical.H) return "uncertain";
        int end=MapEdge(b,dpi),edge=tab?MapEdge(r,dpi):physical.W;
        if(end>physical.H || edge>physical.W) return "uncertain";
        item=new Box(physical.l+MapEdge(x,dpi),physical.t+MapEdge(y,dpi),physical.l+edge,physical.t+end);
        return "corrected";
    }
    static bool MapOwner(IntPtr h,IntPtr child,int pid,string kind) {
        int owner; var cls=new System.Text.StringBuilder(256);
        return child!=IntPtr.Zero && child!=h && MapNative.GetAncestor(child,2)==h &&
            MapNative.GetWindowThreadProcessId(child,out owner)!=0 && owner==pid && MapNative.IsWindowVisible(child) &&
            MapNative.GetClassName(child,cls,cls.Capacity)>0 && cls.ToString().StartsWith("WindowsForms10."+kind+".",StringComparison.OrdinalIgnoreCase);
    }
    static string CalibrateMap(IntPtr h,AutomationElement e,string role,ref int x,ref int y,ref int right,ref int bottom) {
        bool tab=role=="TabItem";
        if(!tab && role!="ListItem") return "uia";
        try {
            int pid;
            if(h==IntPtr.Zero || e==null || MapNative.GetWindowThreadProcessId(h,out pid)==0 || MapAwareness(h)!="unaware") return "uncertain";
            var c=e.Current;
            if(c.ProcessId!=pid || c.FrameworkId!="WinForm" || c.IsOffscreen || c.NativeWindowHandle!=0 ||
                c.ControlType!=(tab?ControlType.TabItem:ControlType.ListItem)) return "uncertain";
            var original=c.BoundingRectangle;
            var parent=TreeWalker.RawViewWalker.GetParent(e).Current;
            var a=new IntPtr(parent.NativeWindowHandle);
            if(parent.ProcessId!=pid || parent.ControlType!=(tab?ControlType.Tab:ControlType.List) ||
                !MapOwner(h,a,pid,tab?"SysTabControl32":"LISTBOX") || MapAwareness(a)!="unaware") return "uncertain";
            uint dx,dy;
            if(MapNative.GetDpiForMonitor(MapNative.MonitorFromWindow(h,0),0,out dx,out dy)!=0 || dx!=dy) return "uncertain";
            Box physical=MapClient(a),logical=MapLogicalClient(a);
            int metric;
            if(tab) {
                // TCM_GETROWCOUNT (scalar only); never send TCM_GETITEMRECT.
                if(MapNative.Query(a,0x132c)!=1) return "uncertain";
                var page=MapNative.FindWindowEx(a,IntPtr.Zero,null,null);
                if(!MapOwner(h,page,pid,"Window") || MapNative.GetAncestor(page,1)!=a) return "uncertain";
                metric=MapLogicalClient(page).t-logical.t;
            } else metric=MapNative.Query(a,0x1a1); // LB_GETITEMHEIGHT
            Box item=new Box(x,y,right,bottom);
            string result=MapFit(physical,logical,checked((int)dx),tab,metric,ref item);
            if(!physical.Equals(MapClient(a)) || e.Current.BoundingRectangle!=original) return "uncertain";
            bool matches=original.Left==x && original.Top==y && original.Right==right && original.Bottom==bottom;
            if(!matches) {
                // A second call may receive the already corrected box.
                if(result!="verified") return "uncertain";
                var raw=new Box(checked((int)original.Left),checked((int)original.Top),checked((int)original.Right),checked((int)original.Bottom));
                if(MapFit(physical,logical,(int)dx,tab,metric,ref raw)!="corrected" || !raw.Equals(item)) return "uncertain";
            }
            x=item.l; y=item.t; right=item.r; bottom=item.b;
            return result;
        } catch(Exception) { return "uncertain"; }
    }
}
