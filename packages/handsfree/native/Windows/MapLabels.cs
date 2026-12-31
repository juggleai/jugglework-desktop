using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Text;
using Json=System.Collections.Generic.Dictionary<string,object>;

static partial class ReadOnly {
    static Rectangle LabelRect(int[] a) { return new Rectangle(a[0],a[1],a[2],a[3]); }

    static string LabelName(string name) {
        var text=new StringBuilder();
        for(int i=0;i<name.Length;i++) {
            int length=Char.IsSurrogatePair(name,i)?2:1;
            if(CharUnicodeInfo.GetUnicodeCategory(name,i)!=UnicodeCategory.PrivateUse)
                text.Append(name,i,length);
            i+=length-1;
        }
        return text.ToString().Trim();
    }

    sealed class LabelNode {
        public Json Data;
        public string Role,Name,Raw,Parent;
        public Rectangle Box;
        public int Index,Rank,Pairs;
        public bool Hidden;
        public LabelNode(Json data,int index) {
            Data=data; Index=index;
            Raw=(string)data["rawId"]; Parent=(string)data["parent"];
            Role=(string)data["role"]; Name=LabelName((string)data["name"]);
            Box=LabelRect((int[])data["rect"]);
            Rank=(Role=="Text"?4:(bool)data["enabled"]?0:2)+((string)data["confidence"]=="uncertain"?1:0);
            Hidden=Role=="Text" && Name.Length==0;
        }
        public bool Wraps(LabelNode child) {
            return !String.IsNullOrEmpty(Raw) && Raw==child.Parent && Name.Length>0 && Name==child.Name &&
                Rectangle.Inflate(Box,2,2).Contains(child.Box);
        }
    }

    static List<Json> CompactMap(List<Json> controls,int width,int height) {
        var nodes=new List<LabelNode>();
        var occupied=new List<Rectangle>();
        for(int i=0;i<Math.Min(250,controls.Count);i++) {
            var node=new LabelNode(controls[i],i);
            nodes.Add(node);
            // Even discarded labels and controls beyond the output cap may contain text.
            occupied.Add(node.Box);
        }
        var pairs=new List<Tuple<LabelNode,LabelNode>>();
        foreach(var p in nodes) foreach(var c in nodes) {
            if(p==c || !p.Wraps(c)) continue;
            if(c.Role=="Text") c.Hidden=true;
            if((p.Role=="MenuItem" && c.Role=="Button") || (p.Role=="Button" && c.Role=="MenuItem")) {
                p.Pairs++; c.Pairs++;
                pairs.Add(Tuple.Create(p,c));
            }
        }
        foreach(var pair in pairs) {
            var p=pair.Item1; var c=pair.Item2;
            if(p.Pairs!=1 || c.Pairs!=1) continue;
            if(p.Rank<=c.Rank) c.Hidden=true; else p.Hidden=true;
        }
        nodes.RemoveAll(n=>n.Hidden);
        nodes.Sort((a,b)=>a.Rank!=b.Rank?a.Rank.CompareTo(b.Rank):a.Index.CompareTo(b.Index));
        if(nodes.Count>80) nodes.RemoveRange(80,nodes.Count-80);
        var frame=new Rectangle(0,0,width,height);
        // Allocate scarce space to actions first, then restore tree order for stable IDs.
        foreach(var n in nodes) {
            var copy=new Json(n.Data);
            copy.Remove("rawId"); copy.Remove("parent");
            copy["name"]=n.Name;
            copy["badge"]=(string)copy["confidence"]=="uncertain"?null:PlaceLabel(n.Box,frame,occupied);
            n.Data=copy;
        }
        nodes.Sort((a,b)=>a.Index.CompareTo(b.Index));
        var result=new List<Json>();
        foreach(var n in nodes) {
            n.Data["id"]=(result.Count+1).ToString(CultureInfo.InvariantCulture);
            result.Add(n.Data);
        }
        return result;
    }

    static int[] PlaceLabel(Rectangle r,Rectangle frame,List<Rectangle> occupied) {
        const int w=24,h=17;
        int[] xs={r.X+(r.Width-w)/2,r.Left,r.Right-w};
        int[] ys={r.Y+(r.Height-h)/2,r.Top,r.Bottom-h};
        foreach(int gap in new[]{3,12,24}) {
            for(int i=0;i<3;i++) {
                int x=Math.Max(0,Math.Min(xs[i],frame.Width-w));
                int y=Math.Max(0,Math.Min(ys[i],frame.Height-h));
                foreach(var b in new[]{new Rectangle(x,r.Top-gap-h,w,h),new Rectangle(x,r.Bottom+gap,w,h),
                    new Rectangle(r.Left-gap-w,y,w,h),new Rectangle(r.Right+gap,y,w,h)}) {
                    if(!frame.Contains(b)) continue;
                    var padded=Rectangle.Inflate(b,1,1);
                    if(occupied.Exists(o=>o.IntersectsWith(padded))) continue;
                    var line=LabelLeader(r,b);
                    if(occupied.Exists(o=>o.IntersectsWith(line))) continue;
                    occupied.Add(padded); occupied.Add(line);
                    return new[]{b.X,b.Y,b.Width,b.Height};
                }
            }
        }
        return null;
    }

    // One pixel wide, excluding both endpoints inside the control and badge.
    static Rectangle LabelLeader(Rectangle r,Rectangle b) {
        if(b.Bottom<=r.Top || b.Top>=r.Bottom) {
            int x=(Math.Max(b.Left,r.Left)+Math.Min(b.Right,r.Right))/2;
            return Rectangle.FromLTRB(x,Math.Min(b.Bottom,r.Bottom),x+1,Math.Max(b.Top,r.Top));
        }
        int y=(Math.Max(b.Top,r.Top)+Math.Min(b.Bottom,r.Bottom))/2;
        return Rectangle.FromLTRB(Math.Min(b.Right,r.Right),y,Math.Max(b.Left,r.Left),y+1);
    }

    static void DrawMapLabels(Graphics g,List<Json> controls) {
        using(var font=new Font(FontFamily.GenericSansSerif,12,FontStyle.Bold,GraphicsUnit.Pixel))
        using(var pen=new Pen(Color.DeepPink))
        using(var format=new StringFormat { Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center,
            FormatFlags=StringFormatFlags.NoWrap }) {
            foreach(var node in controls) {
                if((string)node["confidence"]=="uncertain") continue;
                var r=LabelRect((int[])node["rect"]);
                if(r.Width>1 && r.Height>1) g.DrawRectangle(pen,r.X,r.Y,r.Width-1,r.Height-1);
                if(node["badge"]==null) continue;
                var b=LabelRect((int[])node["badge"]);
                g.FillRectangle(Brushes.DeepPink,LabelLeader(r,b));
                g.FillRectangle(Brushes.DarkBlue,b);
                g.DrawString((string)node["id"],font,Brushes.White,b,format);
            }
        }
    }
}
