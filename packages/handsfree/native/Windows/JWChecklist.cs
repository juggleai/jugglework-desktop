using System;
using System.Drawing;
using System.Text.RegularExpressions;
using System.Windows.Forms;

sealed class JWChecklist : Form {
    JWChecklist() {
        Text="JWChecklist · 本地清单预览";
        Font=new Font("Microsoft YaHei UI",10);
        ClientSize=new Size(490,315);
        FormBorderStyle=FormBorderStyle.FixedDialog;
        MaximizeBox=false;
        StartPosition=FormStartPosition.CenterScreen;
        var title=new TextBox {Name="title",AccessibleName="清单标题",MaxLength=32,Bounds=new Rectangle(22,48,444,32)};
        var star=new CheckBox {Name="star",Text="标记",AutoSize=true,Location=new Point(22,97)};
        var priority=new ListBox {Name="priority",AccessibleName="优先级",Bounds=new Rectangle(110,130,150,62)};
        priority.Items.AddRange(new object[]{"普通","重要"});
        priority.SelectedIndex=0;
        var preview=new Button {Name="preview",Text="生成预览",Bounds=new Rectangle(326,130,140,44)};
        var result=new Label {Name="result",Text="预览：",Bounds=new Rectangle(22,206,444,88)};
        Controls.AddRange(new Control[]{title,star,priority,preview,result,
            new Label {Text="清单标题（1–32 个汉字）",AutoSize=true,Location=new Point(22,16)},
            new Label {Text="优先级",AutoSize=true,Location=new Point(22,130)},
            new Label {Text="仅本地预览，不保存",AutoSize=true,Location=new Point(293,94)}});
        preview.Click+=delegate {
            if(!preview.Enabled || !Regex.IsMatch(title.Text,@"\A[一-龥]{1,32}\z")) return;
            // UIA Select can change the native index without refreshing SelectedItem.
            int index=priority.SelectedIndex;
            if(index<0) return;
            result.Text="预览："+title.Text+" · "+priority.Items[index]+" · "+(star.Checked?"已标记":"未标记");
            title.Enabled=star.Enabled=priority.Enabled=preview.Enabled=false;
        };
    }
    [STAThread] static void Main() {
        Application.EnableVisualStyles();
        Application.Run(new JWChecklist());
    }
}
