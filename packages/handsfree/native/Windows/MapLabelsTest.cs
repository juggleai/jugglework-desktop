using System;
using System.Collections.Generic;
using Json=System.Collections.Generic.Dictionary<string,object>;
static partial class ReadOnly {
    static Json Node(string id,string parent,string role,string name,int x,string confidence="uia") {
        return new Json{{"rawId",id},{"parent",parent},{"role",role},{"name",name},{"enabled",true},
            {"confidence",confidence},{"rect",new[]{x,62,72,48}},{"center",new[]{x+36,86}}};
    }
    static void Main() {
        var nodes=new List<Json>{Node("1","","MenuItem","文件",8),Node("2","1","Button","文件",8),
            Node("3","2","Text","文件",8),Node("4","","Button","加粗",110),Node("5","4","Text","\ue8dd",110),
            Node("6","","Button","加粗",210),Node("7","","TabItem","摘要",310,"uncertain")};
        var result=CompactMap(nodes,420,180);
        if(result.Count!=4 || result[3]["badge"]!=null)throw new Exception("dedup or uncertainty");
        for(int i=0;i<3;i++)if(result[i]["badge"]==null || result[i].ContainsKey("parent"))throw new Exception("badge");
        Console.WriteLine("PASS menu, icon, distinct controls, uncertain geometry");
    }
}
