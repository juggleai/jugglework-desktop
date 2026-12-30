// Run the compiled Windows host instead of compiling a second copy in PowerShell.
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
const host=resolve(import.meta.dirname,'../JuggleWork.ComputerUse.Windows.exe');
const {verifiedText,width,height,changedEditorPixels}=JSON.parse(execFileSync(host,['notepad-roundtrip'],{encoding:'utf8',maxBuffer:8388608}));
console.log({verifiedText,width,height,changedEditorPixels});
