import {execFileSync} from 'node:child_process';
import {dirname,join} from 'node:path';
const root=process.env.SystemRoot;
const fx=join(root,'Microsoft.NET','Framework64','v4.0.30319');
const refs=['System.Runtime','System.Runtime.WindowsRuntime','WPF/WindowsBase','WPF/UIAutomationClient','WPF/UIAutomationTypes'].map(n=>join(fx,n+'.dll'));
for(const name of ['Foundation','Graphics','Storage']) refs.push(join(root,'System32','WinMetadata',`Windows.${name}.winmd`));
const output=process.argv[2] ?? 'JuggleWork.ComputerUse.Windows.exe';
function compile(out,...args) {
  execFileSync(join(fx,'csc.exe'),['/nologo','/codepage:65001','/platform:anycpu','/optimize+','/out:'+out,...args],{cwd:import.meta.dirname,stdio:'inherit'});
}
try {
  compile(join(dirname(output),'JWChecklist.exe'),'/target:winexe','JWChecklist.cs');
  compile(join(dirname(output),'JWRequest.exe'),'/target:winexe','JWRequest.cs');
  compile(output,'/r:System.Web.Extensions.dll',...refs.map(r=>'/r:'+r),'Host.cs','PipeRelay.cs','ReadOnly.cs','VisualMap.cs','ViewControl.cs','HoverProfile.cs','MapGeometry.cs','MapLabels.cs','Control.cs','Checklist.cs','RequestForm.cs',join('P0','NotepadProbe.cs'));
} catch {process.exitCode=1;}
