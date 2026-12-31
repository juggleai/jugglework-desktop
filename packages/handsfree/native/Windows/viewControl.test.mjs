import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

const cwd=import.meta.dirname, root=process.env.SystemRoot;
const fx=join(root,'Microsoft.NET','Framework64','v4.0.30319');
const refs=['System.Runtime','System.Runtime.WindowsRuntime','WPF/WindowsBase','WPF/UIAutomationClient','WPF/UIAutomationTypes'].map(n=>join(fx,n+'.dll'));
for(const name of ['Foundation','Graphics','Storage']) refs.push(join(root,'System32','WinMetadata',`Windows.${name}.winmd`));
const dir=mkdtempSync(join(cwd,'.view-test-'));
const mode=process.argv[2];
if(mode && !['desktop','C1','E','C1-watch','P211','Note-A2','Note-D1','Paint-watch','Paint-patterns','Paint-zoom','compile'].includes(mode))throw Error('Unknown probe mode');
const test=join(dir,mode?'Fix3Probe.exe':'ViewTests.exe');
try {
  execFileSync(join(fx,'csc.exe'),['/nologo','/codepage:65001','/main:ReadOnly','/out:'+test,'/r:System.Web.Extensions.dll',...refs.map(r=>'/r:'+r),
    'Host.cs','PipeRelay.cs','ReadOnly.cs','VisualMap.cs','ViewControl.cs','HoverProfile.cs','MapGeometry.cs','MapLabels.cs','Control.cs','Checklist.cs','RequestForm.cs',join('P0','NotepadProbe.cs'),...(mode==='desktop'?['DesktopTests.cs']:mode?['/r:System.Windows.Forms.dll','Fix3Probe.cs']:['ViewTests.cs'])],{cwd,stdio:'inherit'});
  if(mode!=='compile')execFileSync(test,mode?[mode]:[],{cwd,stdio:'inherit',timeout:mode?120000:15000});
} finally {rmSync(dir,{recursive:true,force:true});}
