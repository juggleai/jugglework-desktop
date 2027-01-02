import { app, BrowserWindow, ipcMain, Menu, powerMonitor, screen, session, shell, systemPreferences } from "electron";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createDesktopPet } from "../pet-window.mjs";
import { installMediaPermissionHandlers } from "../media-permissions.mjs";
import { createTrial } from "./trial.mjs";
import { createVisionSession } from "./vision.mjs";

const profile=join(app.getPath("appData"),"com.juggleai.jugglework.p16");
const resources=process.resourcesPath;
const binary=()=>join(resources,"helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse");
const page=join(resources,"app-dist/screen-voice.html");
app.setPath("userData",profile);
app.setName("JuggleWork P16");
app.commandLine.appendSwitch("disable-background-networking");

if (!app.requestSingleInstanceLock()) app.quit();
else {
  let host,pet,trial,vision,quitting=false;
  const show=()=>{ if (!quitting && host && !host.isDestroyed()) {host.show();host.focus();} };
  app.on("second-instance",show);
  app.on("activate",show);
  app.on("before-quit",()=>{
    if (quitting) return;
    quitting=true;
    pet?.dispose();
    vision?.reset();
    trial?.report({ready:false,recording:false,interruptListening:false,crossActive:false,continuous:false,vision:false});
    host?.destroy();
  });
  async function command(kind) {
    const status=()=>systemPreferences.getMediaAccessStatus("microphone");
    if (quitting) return status();
    switch (kind) {
      case "accessibility":
        systemPreferences.isTrustedAccessibilityClient(true);
        await trial.permissions();
        break;
      case "capture":
        execFile(binary(),["--request-screen-recording"],{timeout:60000},()=>{});
        await trial.screenPermission();
        break;
      case "microphone":
        if (status()==="not-determined") await systemPreferences.askForMediaAccess("microphone");
        else if (status()==="denied") await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
        trial.report({});
        break;
      case "restart": app.relaunch(); app.quit(); break;
      case "start": if (status()!=="granted") break;
        await pet.trialCommand("start");
        break;
      case "refresh": case "stop": await pet.trialCommand(kind); break;
      case "status": break;
      default: throw Error("unsupported");
    }
    return status();
  }
  app.whenReady().then(async()=>{
    trial=createTrial({p16:true,p13:true,visionTrial:true,dialogueTrial:true,automaticCalculator:true,
      crossApp:true,profile,resources,originalEnv:"",shell,systemPreferences});
    // Local recognition only. No server import or cloud credential lookup.
    trial.configured=async()=>false;
    trial.session=async()=>{throw Error("local_only");};
    trial.report({standalone:true});
    vision=createVisionSession(join(resources,"vision"));
    installMediaPermissionHandlers(session,()=>host);
    host=new BrowserWindow({width:490,height:505,show:false,resizable:false,minimizable:true,
      webPreferences:{preload:join(import.meta.dirname,"p16-voice-preload.cjs"),
        contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
    host.webContents.setWindowOpenHandler(()=>({action:"deny"}));
    host.webContents.on("will-navigate",event=>event.preventDefault());
    host.webContents.on("render-process-gone",()=>app.quit());
    host.on("close",event=>{if (!quitting) {event.preventDefault();host.hide();}});
    ipcMain.handle("p16:command",(event,kind)=>{
      if (event.sender!==host.webContents || event.senderFrame!==host.webContents.mainFrame ||
          event.senderFrame.url!==pathToFileURL(page).href) throw Error("invalid_host");
      return command(kind);
    });
    pet=createDesktopPet({BrowserWindow,ipcMain,screen,Menu,getMainWindow:()=>host,
      preferencesPath:join(profile,"desktop-pet.json"),preloadPath:join(import.meta.dirname,"../pet-preload.mjs"),
      loadPage:window=>window.loadFile(join(resources,"app-dist/pet.html")),
      screenAssistant:{dialogue:true,integratedGuide:false,automaticCalculator:true,crossApp:true,extended:true,
        discoverApps:true,genericControls:true,visualTasks:true,modelTasks:true,robustTasks:true,adaptiveTasks:true,
        trial,vision,powerMonitor,binary,meetingActive:()=>false}});
    Menu.setApplicationMenu(Menu.buildFromTemplate([{label:app.getName(),submenu:[
      {label:"显示语音助手",click:show},{label:"刷新权限",click:()=>void command("refresh")},
      {type:"separator"},{label:"开始智能语音任务",click:()=>void command("start")},
      {label:"停止对话",click:()=>void command("stop")},{type:"separator"},
      {label:"退出 JuggleWork P16",role:"quit",accelerator:"Cmd+Q"}
    ]}]));
    await host.loadFile(page);
    show();
  }).catch(e=>{console.error("P16 initialization failed",e);app.quit();});
}
