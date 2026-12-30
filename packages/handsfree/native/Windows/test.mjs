import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const entry=fileURLToPath(new URL('../../bin/jugglework-handsfree-computer-use.mjs',import.meta.url));
async function session(run){
  const child=spawn(process.execPath,[entry,'mcp'],{stdio:['pipe','pipe','inherit'],timeout:30000});
  const responses=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id=0;
  async function request(method,params={},notify=false){
    const token=notify?undefined:++id;
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:token,method,params})+'\n');
    if(notify)return;
    const msg=JSON.parse((await responses.next()).value);
    assert.equal(msg.id,token);
    return msg;
  }
  try {await run(request);} finally {child.stdin.end();}
}
await session(async rpc=>{
  assert.equal((await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}})).result.protocolVersion,'2025-06-18');
  await rpc('notifications/initialized',{},true);
  assert.deepEqual((await rpc('tools/list')).result.tools.map(t=>t.name),['display_info','cua_verify_capture']);
  for(const params of [{name:'cua_type'},{name:'cua_verify_capture',arguments:{hwnd:1}},{name:'notepad'}])
    assert.equal((await rpc('tools/call',params)).error.code,-32602);
  const info=JSON.parse((await rpc('tools/call',{name:'display_info'})).result.content[0].text);
  assert.equal(info.mappingCases,300);
  const result=(await rpc('tools/call',{name:'cua_verify_capture'})).result;
  assert.ok(!result.isError);
  assert.equal(result.content.length,1);
  assert.equal(result.content[0].type,'text');
  assert.equal(result.content[0].text.match(/physical=25 occluded=120000 fresh=120000/g)?.length,info.screens);
  console.log(info,result.content[0].text);
});
await session(async rpc=>assert.equal((await rpc('tools/list')).error.code,-32002));
console.log('PASS HandsFree Windows MCP');
