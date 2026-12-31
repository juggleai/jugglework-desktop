using System;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using System.Web.Script.Serialization;

static class VisualFixture {
    [STAThread] static void Main(string[] args) {
        if(args[0]=="item") {
            using(var p=Process.GetProcessById(int.Parse(args[1]))) {
                for(int i=0;i<100 && p.MainWindowHandle==IntPtr.Zero;i++) { System.Threading.Thread.Sleep(50); p.Refresh(); }
                if(p.MainWindowHandle==IntPtr.Zero) Environment.Exit(1);
                Console.OutputEncoding=new System.Text.UTF8Encoding(false);
                Console.WriteLine(new JavaScriptSerializer().Serialize(new {hwnd=p.MainWindowHandle.ToInt64().ToString(),pid=p.Id,
                    start=p.StartTime.ToFileTimeUtc().ToString(),title=p.MainWindowTitle,app=p.ProcessName}));
            }
            return;
        }
        if(args[0]=="png") {
            using(var image=new Bitmap(Console.OpenStandardInput())) {
                var color=image.GetPixel(int.Parse(args[1]),int.Parse(args[2]));
                if(color.ToArgb()!=Color.DarkBlue.ToArgb()) Environment.Exit(1);
                if(args.Length==5 && image.GetPixel(int.Parse(args[3]),int.Parse(args[4])).ToArgb()!=Color.Lime.ToArgb()) Environment.Exit(2);
            }
            return;
        }
        var mode=args[0];
        var form=new Form {Text=mode=="sensitive"?"确认付款":mode=="login"?"Sign in":"Map sample",ClientSize=new Size(600,450)};
        form.Controls.Add(new TextBox {AccessibleName="SampleBody",Text="SampleBody",UseSystemPasswordChar=mode=="secret"});
        var box=new CheckBox {Top=40,Width=200,Text=new string('A',100)};
        form.Controls.Add(box);
        if(mode=="tabs" || mode=="terminal") {
            if(mode=="terminal") form.Text="Windows Terminal";
            var tabs=new TabControl {Bounds=new Rectangle(10,100,580,220)};
            foreach(string name in new[]{"General","Details","查看","查看","权限设置","https://example.invalid"}) tabs.TabPages.Add(name);
            var status=new Label {Text="Ready",Top=350};
            form.Controls.AddRange(new Control[]{tabs,status,new Button{Text="摘要",Top=380}});
            form.Shown+=delegate {
                var reader=new System.Threading.Thread(new System.Threading.ThreadStart(delegate {
                    string op;
                    while((op=Console.ReadLine())!=null) {
                        form.Invoke((Action)delegate {
                            switch(op) {
                                case "move": form.Left+=20; break;
                                case "focus": box.Focus(); break;
                                case "status": status.Text="Updated"; break;
                                case "chrome": form.MaximizeBox=false; break;
                                case "toggle": box.Checked=true; break;
                                case "disable": tabs.Enabled=false; break;
                                case "secret": status.Text="密码"; break;
                            }
                        });
                        Console.WriteLine("done");
                    }
                }));
                reader.IsBackground=true; reader.Start();
            };
        }
        form.Controls.Add(new Label {AccessibleName="Marker",BackColor=Color.Lime,Bounds=new Rectangle(420,30,100,40)});
        var timer=new Timer {Interval=20};
        if(mode=="changing") {
            timer.Tick+=delegate {box.Text=Guid.NewGuid().ToString();}; timer.Start();
        }
        for(int i=0;i<(mode=="large"?260:mode=="many"?90:0);i++)
            form.Controls.Add(new Label {Text=i.ToString(),Bounds=new Rectangle(i%10*55,80+i/10*24,50,20)});
        Application.Run(form);
    }
}
