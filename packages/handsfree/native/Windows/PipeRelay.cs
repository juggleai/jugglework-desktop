using System;
using System.IO;
using System.IO.Pipes;
using System.Diagnostics;
using System.Threading;
using System.Text;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// Broker and MCP each own a relay via private redirected stdio. No credentials in argv.
static class PipeRelay {
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientProcessId(SafePipeHandle h,out int id);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerProcessId(SafePipeHandle h,out int id);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientSessionId(SafePipeHandle h,out int id);
    static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
    static void Check(PipeStream stream,bool server) {
        int pid,session;
        var handle=stream.SafePipeHandle;
        if(!(server?GetNamedPipeClientProcessId(handle,out pid):GetNamedPipeServerProcessId(handle,out pid))) throw new UnauthorizedAccessException();
        using(var self=Process.GetCurrentProcess()) using(var peer=Process.GetProcessById(pid)) {
            if(peer.SessionId!=self.SessionId || !String.Equals(peer.MainModule.FileName,self.MainModule.FileName,StringComparison.OrdinalIgnoreCase)) throw new UnauthorizedAccessException();
            if(server && (!GetNamedPipeClientSessionId(handle,out session)||session!=self.SessionId)) throw new UnauthorizedAccessException();
        }
    }
    static void Serve(string name,SecurityIdentifier user) {
        var acl=new PipeSecurity();
        acl.SetAccessRuleProtection(true,false);
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
        acl.AddAccessRule(new PipeAccessRule(user,PipeAccessRights.FullControl,AccessControlType.Allow));
        bool ready=false;
        for(;;) using(var server=new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,16384,16384,acl)) {
            if(!ready){Console.WriteLine("ready");ready=true;}
            server.WaitForConnection();
            try {
                Check(server,true);
                var reader=new StreamReader(server,Utf8);
                var writer=new StreamWriter(server,Utf8){AutoFlush=true};
                for(;;) {
                    var task=reader.ReadLineAsync();
                    // Pairing (120s) and test approval (180s) are separate phases.
                    if(!task.Wait(330000)||task.Result==null||task.Result.Length>8192) break;
                    Console.WriteLine(task.Result);
                    var response=Console.ReadLine();
                    if(response==null) return;
                    writer.WriteLine(response);
                    if(task.Result=="cua_get_window_state") {server.WaitForPipeDrain();break;}
                }
            } catch(Exception) {} finally {Console.WriteLine("disconnected");}
        }
    }
    public static int Run(string mode,string suffix) {
        if(!System.Text.RegularExpressions.Regex.IsMatch(suffix,"^[a-z0-9]{1,64}$")) return 2;
        Console.InputEncoding=Console.OutputEncoding=Utf8;
        var user=WindowsIdentity.GetCurrent().User;
        string name="jw-cua-"+user.Value+"-"+Process.GetCurrentProcess().SessionId+"-"+suffix;
        // Exit even while waiting for a connection when the owning process dies.
        var owner=Process.GetProcessById(int.Parse(Console.ReadLine()));
        new Thread(()=>{owner.WaitForExit();Environment.Exit(0);}){IsBackground=true}.Start();
        if(mode=="serve") {Serve(name,user);return 0;}
        using(var client=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.None,TokenImpersonationLevel.Identification)) {
            client.Connect(2500); Check(client,false);
            var reader=new StreamReader(client,Utf8);
            var writer=new StreamWriter(client,Utf8){AutoFlush=true};
            string action;
            while((action=Console.ReadLine())!=null) {
                writer.WriteLine(action);
                var response=reader.ReadLine();
                if(response==null)return 1;
                Console.WriteLine(response);
                if(action=="cua_get_window_state") break;
            }
        }
        return 0;
    }
}
