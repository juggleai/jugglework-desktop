using System;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using System.Windows.Automation;
using System.Runtime.InteropServices;

// Compile only MapGeometry.cs and this file with .NET Framework csc /codepage:65001
// /lib:<framework>\WPF /r:WindowsBase.dll,UIAutomationClient.dll,UIAutomationTypes.dll
// /out:<temp>\geometry.exe. Run without arguments for geometry, --live for own fixture too.
static partial class ReadOnly {
    static void Check(bool pass) { if(!pass) throw new Exception("geometry assertion failed"); }
    static void Geometry(int dpi,int width,int first,int total,int inset,int second,int end,int lower) {
        const int x=-810,y=70;
        var list=new Box(x,y,x+width,y+total);
        var logical=new Box(0,0,146,38);
        var strip=new Box(x,y,x+2*dpi,y+dpi);
        for(int n=0;n<2;n++) {
            var row=new Box(x,y+n*19,x+146,y+n*19+19);
            var tab=new Box(x+2+n*48,y+2,x+50+n*48,y+26);
            for(int pass=0;pass<2;pass++) {
                string status=pass==0 && dpi!=96?"corrected":"verified";
                Check(MapFit(list,logical,dpi,false,19,ref row)==status);
                Check(row.Equals(new Box(x,y+(n==0?0:first),x+width,y+(n==0?first:total))));
                Check(MapFit(strip,new Box(0,0,192,96),dpi,true,28,ref tab)==status);
                Check(tab.Equals(new Box(x+(n==0?inset:second),y+inset,x+(n==0?second:end),y+lower)));
            }
        }
        var bad=new Box(x,y,x+145,y+19); var copy=bad;
        Check(MapFit(list,logical,dpi,false,19,ref bad)=="uncertain" && bad.Equals(copy));
        Check(CalibrateMap(IntPtr.Zero,null,"Button",ref bad.l,ref bad.t,ref bad.r,ref bad.b)=="uia" && bad.Equals(copy));
        Console.WriteLine("PASS {0}%",dpi*100/96);
    }
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    sealed class Fixture:Form {
        protected override bool ShowWithoutActivation { get { return true; } }
    }
    [STAThread] static void Main(string[] args) {
        if(args.Length==1 && args[0]=="fixture") {
            Application.EnableVisualStyles();
            using(var f=new Fixture {ShowInTaskbar=false,StartPosition=FormStartPosition.Manual,Location=new Point(108,86),Font=new Font("Microsoft YaHei UI",10)}) {
                var tabs=new TabControl {Bounds=new Rectangle(18,18,240,100)};
                tabs.TabPages.Add("编辑"); tabs.TabPages.Add("摘要");
                var list=new ListBox {Bounds=new Rectangle(110,130,150,62)};
                list.Items.AddRange(new[]{"普通","重要"});
                f.Controls.AddRange(new Control[]{tabs,list});
                f.Show();
                Console.WriteLine(f.Handle);
                for(int i=0;i<2;i++) Console.WriteLine(tabs.RectangleToScreen(tabs.GetTabRect(i)));
                for(int i=0;i<2;i++) Console.WriteLine(list.RectangleToScreen(list.GetItemRectangle(i)));
                var timer=new Timer {Interval=12000}; timer.Tick+=delegate { f.Close(); }; timer.Start();
                Application.Run(f);
            }
            return;
        }
        Geometry(96,146,19,38,2,50,98,26);
        Geometry(120,183,24,48,3,63,123,33);
        Geometry(144,219,29,57,3,75,147,39);
        Geometry(192,292,38,76,4,100,196,52);
        if(args.Length==0 || args[0]!="--live") return;
        Check(SetThreadDpiAwarenessContext(new IntPtr(-4))!=IntPtr.Zero);
        using(var p=Process.Start(new ProcessStartInfo(Application.ExecutablePath,"fixture"){UseShellExecute=false,RedirectStandardOutput=true})) {
            try {
                var h=new IntPtr(long.Parse(p.StandardOutput.ReadLine()));
                int owner; Check(MapNative.GetWindowThreadProcessId(h,out owner)!=0 && owner==p.Id && MapAwareness(h)=="unaware");
                int count=0;
                for(int i=0;i<4;i++) Console.WriteLine(p.StandardOutput.ReadLine());
                foreach(AutomationElement e in AutomationElement.FromHandle(h).FindAll(TreeScope.Descendants,Condition.TrueCondition)) {
                    var c=e.Current;
                    if(c.ControlType!=ControlType.TabItem && c.ControlType!=ControlType.ListItem) continue;
                    var r=c.BoundingRectangle;
                    int x=(int)r.Left,y=(int)r.Top,right=(int)r.Right,bottom=(int)r.Bottom;
                    string role=c.ControlType==ControlType.TabItem?"TabItem":"ListItem";
                    string result=CalibrateMap(h,e,role,ref x,ref y,ref right,ref bottom);
                    Console.WriteLine("{0} {1} => {2} {3},{4} {5}x{6}",role,r,result,x,y,right-x,bottom-y);
                    Check(result=="verified" || result=="corrected");
                    var once=new Box(x,y,right,bottom);
                    Check(CalibrateMap(h,e,role,ref x,ref y,ref right,ref bottom)=="verified" && once.Equals(new Box(x,y,right,bottom)));
                    count++;
                }
                Check(count==4);
            } finally { if(!p.HasExited) p.Kill(); }
        }
    }
}
