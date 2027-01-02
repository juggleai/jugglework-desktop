const {contextBridge,ipcRenderer}=require("electron");
function subscribe(channel,callback) {
  const listener=(_event,payload)=>callback(payload);
  ipcRenderer.on(channel,listener);
  return ()=>ipcRenderer.removeListener(channel,listener);
}
const command=kind=>ipcRenderer.invoke("p16:command",kind);
contextBridge.exposeInMainWorld("screenVoice",{command});
contextBridge.exposeInMainWorld("__JUGGLEWORK_ELECTRON__",{
  system:{askMicrophoneAccess:async()=>{
    const after=await command("microphone");
    return {platform:"darwin",granted:after==="granted",after};
  }},
  pet:{
    guideTrial:{
      decode:(id,samples)=>ipcRenderer.invoke("jugglework:guide:decode",id,samples),
      session:id=>ipcRenderer.invoke("jugglework:guide:session",id),
      ready:()=>ipcRenderer.send("jugglework:guide:ready"),
    },
    guideResult:result=>ipcRenderer.send("jugglework:pet:guide-result",result),
    onGuideVoice:callback=>subscribe("jugglework:pet:guide-voice",callback),
    onState:callback=>subscribe("jugglework:pet:state-changed",callback),
  }
});
