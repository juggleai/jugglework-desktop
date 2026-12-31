// In the isolated preload world, only the current trusted click can authorize
// the exact card action. No gesture token is exposed to the page.
export function installChatGesture(win,focus){
  let click,receipt;
  let binding;
  function clear(){
    if(!binding)return;
    const old=binding;binding=receipt=undefined;
    old.observer.disconnect();focus.lost(old.id);
  }
  function current(){
    const {document}=win;
    const nodes=document.querySelectorAll('section[data-cua-pane]');
    const node=nodes[0];
    return nodes.length===1&&!document.hidden&&node.isConnected&&node.getClientRects().length&&
      !node.closest('[hidden],[inert],[aria-hidden="true"]')?node:null;
  }
  if(focus){
    win.addEventListener('pagehide',clear,true);
    win.document.addEventListener('visibilitychange',()=>{if(win.document.hidden)clear();});
  }
  win.addEventListener('click',event=>{
    click=undefined;
    if(!event.isTrusted)return;
    const button=event.target?.closest?.('button[data-cua-action]');
    if(!button||button.disabled||!button.isConnected)return;
    click={event,button,value:button.dataset.cuaAction};
    win.setTimeout(()=>{if(click?.event===event)click=undefined;},0);
  },true);
  return async (request,send)=>{
    const {action,workspaceId,sessionId,text,requestId,windowId,remember,saved}=request??{};
    if(action==='desktop-toggle'){
      const grant=click;click=undefined;
      if(!grant?.event.eventPhase||!grant.button.isConnected||!win.document.hasFocus()||
        typeof request.enabled!=='boolean'||grant.value!==JSON.stringify([action,request.enabled]))throw Error('CHAT_GESTURE_REQUIRED');
      if(!request.enabled)clear();
      return send();
    }
    if(!['chat-open','chat-approve','chat-resume'].includes(action))return send(binding?.id);
    const scope=JSON.stringify([workspaceId,sessionId]);
    if(focus&&action!=='chat-open'&&(!binding||binding.node!==current()||binding.scope!==scope))throw Error('CHAT_PANE_CHANGED');
    const previous=receipt;receipt=undefined;
    if(action==='chat-approve'&&saved===true&&remember===false&&previous&&win.document.hasFocus()&&
      previous===JSON.stringify([workspaceId,sessionId,requestId,windowId]))return send(binding?.id);
    const grant=click;click=undefined;
    if(!grant?.event.eventPhase||!grant.button.isConnected||!win.document.hasFocus())throw Error('CHAT_GESTURE_REQUIRED');
    const fields=action==='chat-open'?[text]:action==='chat-approve'?[requestId,windowId,remember]:[requestId];
    if(grant.value!==JSON.stringify([action,workspaceId,sessionId,...fields]))throw Error('CHAT_GESTURE_MISMATCH');
    if(focus){
      const node=current();
      if(!node||node.dataset.cuaPane!==scope||!node.contains(grant.button))throw Error('CHAT_PANE_CHANGED');
      if(action==='chat-open'){
        clear();
        const observer=new win.MutationObserver(records=>{
          if(binding?.observer!==observer)return;
          if(current()!==node||node.dataset.cuaPane!==scope||records.some(r=>Array.from(r.removedNodes).some(n=>n===node||n.contains(node))))clear();
        });
        binding={node,scope,observer,id:focus.id()};
        observer.observe(win.document,{subtree:true,childList:true,attributes:true,attributeFilter:['data-cua-pane','hidden','inert','aria-hidden','style','class']});
      }
    }
    const original=binding;
    const result=await send(original?.id);
    if(focus&&original!==binding)throw Error('CHAT_PANE_CHANGED');
    if(action==='chat-open'&&result?.saved===true&&result.windows?.length===1&&result.phase==='pending'){
      receipt=JSON.stringify([workspaceId,sessionId,result.requestId,result.windows[0].id]);
    }
    return result;
  };
}
