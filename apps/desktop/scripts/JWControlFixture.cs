using System;
using System.Windows.Forms;
using System.Linq;
class Fixture {
    [STAThread] static void Main(string[] args) {
        var f=new Form{Text=args[0],Width=530,Height=460,TopMost=true,StartPosition=FormStartPosition.CenterScreen};
        var edit=new TextBox{AccessibleName="Input",Left=20,Top=20,Width=430,Height=45,Multiline=true};
        var scroll=new TextBox{AccessibleName="Long",Left=20,Top=95,Width=430,Height=160,Multiline=true,ScrollBars=ScrollBars.Vertical,
          Lines=Enumerable.Range(1,100).Select(i=>"Line "+i).ToArray()};
        var button=new Button{Text="Verify",Left=20,Top=310,Width=160,Height=42};
        edit.MouseDown+=(s,e)=>Console.WriteLine("down");
        if(args.Length>1) edit.TextChanged+=(s,e)=>f.Text="*"+args[0];
        edit.DoubleClick+=(s,e)=>Console.WriteLine("double");
        edit.KeyUp+=(s,e)=>{if(e.KeyCode==Keys.Home)Console.WriteLine("home");};
        scroll.MouseWheel+=(s,e)=>Console.WriteLine("wheel");
        button.Click+=(s,e)=>Console.WriteLine("verify");
        f.Controls.AddRange(args.Length>1?new Control[]{edit,button}:new Control[]{edit,scroll,button});
        f.Shown+=(s,e)=>{f.Activate();edit.Focus();Console.WriteLine("ready");};
        Application.Run(f);
    }
}
