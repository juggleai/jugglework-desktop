import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

// Compile the pipe implementation from this checkout, never an old unpacked app.
export function testHost(t){
  const root=mkdtempSync(join(tmpdir(),'jw-relay-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const dir=join(root,'native','Windows');mkdirSync(dir,{recursive:true});
  const source=resolve(import.meta.dirname,'../../../packages/handsfree');
  for(const file of ['bin/jugglework-handsfree-computer-use.mjs','src/windows-mcp.mjs']){
    mkdirSync(resolve(root,file,'..'),{recursive:true});
    copyFileSync(join(source,file),join(root,file));
  }
  execFileSync(process.execPath,[join(source,'native/Windows/build.mjs'),
    join(dir,'JuggleWork.ComputerUse.Windows.exe'),'release'],{stdio:'inherit'});
  return root;
}
