using System;
using System.Drawing;
using System.Windows.Forms;

sealed class JWRequest : Form {
    JWRequest() {
        Text="JWRequest · 本地工单草稿";
        Font=new Font("Microsoft YaHei UI",10);
        ClientSize=new Size(440,250);
        FormBorderStyle=FormBorderStyle.FixedDialog;
        MaximizeBox=false;
        StartPosition=FormStartPosition.CenterScreen;
        var tabs=new TabControl {Bounds=new Rectangle(18,18,404,180)};
        var edit=new TabPage("编辑");
        var preview=new TabPage("摘要");
        var category=new ComboBox {Name="category",AccessibleName="类别",DropDownStyle=ComboBoxStyle.DropDownList,
            Bounds=new Rectangle(110,24,230,32)};
        category.Items.AddRange(new object[]{"设备","软件"});
        category.SelectedIndex=0;
        var normal=new RadioButton {Text="普通",AutoSize=true,Location=new Point(110,83),Checked=true};
        var urgent=new RadioButton {Text="紧急",AutoSize=true,Location=new Point(225,83)};
        edit.Controls.AddRange(new Control[]{category,normal,urgent,
            new Label {Text="类别",AutoSize=true,Location=new Point(24,28)},
            new Label {Text="优先级",AutoSize=true,Location=new Point(24,85)}});
        var summary=new Label {Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleCenter};
        preview.Controls.Add(summary);
        tabs.TabPages.AddRange(new[]{edit,preview});
        tabs.SelectedIndexChanged+=delegate {
            if(tabs.SelectedTab==preview)
                summary.Text=category.Items[category.SelectedIndex]+" · "+(urgent.Checked?"紧急":"普通");
        };
        Controls.Add(tabs);
        Controls.Add(new Label {Text="离线草稿 · 不保存、不提交",AutoSize=true,Location=new Point(20,210)});
    }
    [STAThread] static void Main() {
        Application.EnableVisualStyles();
        Application.Run(new JWRequest());
    }
}
