import {execFileSync} from 'node:child_process';
import {dirname,join} from 'node:path';
const root=process.env.SystemRoot;
const fx=join(root,'Microsoft.NET','Framework64','v4.0.30319');
const refs=['System.Runtime','System.Runtime.WindowsRuntime','WPF/WindowsBase','WPF/UIAutomationClient','WPF/UIAutomationTypes'].map(n=>join(fx,n+'.dll'));
for(const name of ['Foundation','Graphics','Storage']) refs.push(join(root,'System32','WinMetadata',`Windows.${name}.winmd`));
const output=process.argv[2] ?? 'JuggleWork.ComputerUse.Windows.exe';
const profile=process.argv[3] ?? 'preview';
if(!['preview','release'].includes(profile) || process.argv.length>4 || output.startsWith('-')) throw Error('Expected [output.exe] [preview|release]');
function compile(out,...args) {
  execFileSync(join(fx,'csc.exe'),['/nologo','/codepage:65001','/platform:anycpu','/optimize+','/out:'+out,...args],{cwd:import.meta.dirname,stdio:'inherit'});
}
try {
  if(profile==='preview') {
    compile(join(dirname(output),'JWChecklist.exe'),'/target:winexe','JWChecklist.cs');
    compile(join(dirname(output),'JWRequest.exe'),'/target:winexe','JWRequest.cs');
  }
  const options=profile==='release'?['/define:HANDSFREE_RELEASE']:['Checklist.cs','RequestForm.cs'];
  compile(output,'/r:System.Web.Extensions.dll',...refs.map(r=>'/r:'+r),...options,'Host.cs','PipeRelay.cs','ReadOnly.cs','VisualMap.cs','ViewControl.cs','HoverProfile.cs','MapGeometry.cs','MapLabels.cs','Control.cs',join('P0','NotepadProbe.cs'));
} catch {process.exitCode=1;}
