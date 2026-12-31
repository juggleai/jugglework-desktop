import {win32 as path} from 'node:path';

function requireLive(condition){if(!condition)throw Error('CHAT_RUNTIME_UNAVAILABLE');}

export function localChatScope(state,request){
  const selected=state.workspaces.find(w=>w.id===state.activeId);
  if(state.activeId&&(!selected||selected.workspaceType!=='local'||selected.fileAssistantManaged||selected.automationManaged||
    selected.sandboxRunId||selected.sandboxContainerName||(selected.sandboxBackend&&selected.sandboxBackend!=='none')))return null;
  if(request.workspaceId==='@desktop'){
    if(selected&&!selected.hidden&&selected.path?.trim())return null;
    return /^local:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.sessionId)?'@desktop':null;
  }
  return selected&&!selected.hidden&&selected.path?.trim()&&selected.id===request.workspaceId?selected.id:null;
}

// Only the desktop-owned loopback engine may receive the runtime credentials.
// Return a local comparison key, never config, session content or credentials.
export async function chatRuntime({engine,directory,sessionId,command,request=fetch}){
  requireLive(engine?.running===true&&Number.isSafeInteger(engine.pid)&&engine.pid>0);
  requireLive(Number.isInteger(engine.port)&&engine.port>0&&engine.port<=65535&&engine.baseUrl===`http://127.0.0.1:${engine.port}`);
  requireLive(typeof directory==='string'&&path.isAbsolute(directory)&&/^ses_[a-zA-Z0-9_-]{1,128}$/.test(sessionId));
  if(command!==undefined)requireLive(Array.isArray(command)&&command.length>0);
  const headers={accept:'application/json'};
  if(engine.opencodePassword)headers.authorization='Basic '+Buffer.from(`${engine.opencodeUsername||'opencode'}:${engine.opencodePassword}`).toString('base64');
  const signal=AbortSignal.timeout(2200);
  async function get(route){
    const url=new URL(route,engine.baseUrl);url.searchParams.set('directory',directory);
    const response=await request(url,{headers,redirect:'error',cache:'no-store',signal});
    requireLive(response.ok);return response.json();
  }
  const session=await get('/session/'+sessionId);
  if(command!==undefined){
    const [status,config]=await Promise.all([get('/mcp'),get('/config')]);
    const entry=config?.mcp?.['computer-use'];
    requireLive(status?.['computer-use']?.status==='connected'&&entry?.type==='local'&&entry.enabled!==false&&
      JSON.stringify(entry.command)===JSON.stringify(command));
  }
  requireLive(session?.id===sessionId&&!session.time?.archived&&typeof session.directory==='string'&&
    path.relative(directory,session.directory)==='');
  return JSON.stringify([engine.pid,engine.baseUrl,directory,sessionId,session.projectID,session.time?.created]);
}
