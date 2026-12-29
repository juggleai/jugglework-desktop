// Share the enclosing host framework. Never modify the source Electron distribution.
const fs = require('node:fs');
const path = require('node:path');
const run = require('node:child_process').execFileSync;

exports.buildHelper = function buildHelper(root, electron, identity = '-', releaseHost) {
  const signed = identity !== '-';
  const flags = signed ? ['--options','runtime','--timestamp'] : ['--timestamp=none'];
  function seal(target, ent) {
    run('/usr/bin/codesign',['--force','--sign',identity,...flags,...(ent ? ['--entitlements',ent] : []),target]);
    run('/usr/bin/codesign',['--verify','--strict',target]);
  }
  const src = path.resolve(electron, '../..');
  const host = releaseHost ? path.join(releaseHost, 'Contents/Frameworks') : path.join(root, 'ProbeHost.app/Contents/Frameworks');
  const app = path.join(host, 'HyperFrames.app');
  const dest = path.join(app, 'Contents');
  const exe = path.join(dest, 'MacOS/HyperFrames');
  const modules = path.join(dest, 'Resources/app');
  const frameworks = path.join(dest, 'Frameworks');
  for (const dir of [modules, frameworks, path.dirname(exe)]) fs.mkdirSync(dir, {recursive:true});
  const library = !signed && process.argv.includes('--local-framework') ? frameworks : host;
  const shared = path.join(src, 'Frameworks');
  if (!releaseHost) for (const name of fs.readdirSync(shared).filter(n=>n.endsWith('.framework'))) {
    fs.cpSync(path.join(shared,name),path.join(library,name),{recursive:true,verbatimSymlinks:true,mode:fs.constants.COPYFILE_FICLONE});
    if (signed) {
      const framework = path.join(library,name);
      const code = [];
      function collect(dir) {
        for (const item of fs.readdirSync(dir,{withFileTypes:true})) {
          const file = path.join(dir,item.name);
          if (item.isDirectory()) collect(file);
          else if (item.isFile() && (item.name.endsWith('.dylib') || item.name === 'chrome_crashpad_handler')) code.push(file);
        }
      }
      collect(framework);
      for (const file of code) seal(file);
      seal(framework);
    }
  }
  if (library !== frameworks) {
    const name = 'Electron Framework.framework';
    const resources = path.join(frameworks,name,'Versions/A/Resources');
    fs.mkdirSync(resources,{recursive:true});
    fs.cpSync(path.join(shared,name,'Versions/A/Resources'),resources,{recursive:true,verbatimSymlinks:true,mode:fs.constants.COPYFILE_FICLONE});
    fs.symlinkSync('A',path.join(frameworks,name,'Versions/Current'));
    fs.symlinkSync('Versions/Current/Resources',path.join(frameworks,name,'Resources'));
    run('/usr/bin/xcrun',['clang','-dynamiclib','-x','c','-','-o',path.join(resources,'../Electron Framework')],{input:'int hf_resource_bundle = 1;'});
    fs.symlinkSync('Versions/Current/Electron Framework',path.join(frameworks,name,'Electron Framework'));
    seal(path.join(frameworks,name));
  }
  function link(binary) {
    const plist = path.resolve(binary,'../../Info.plist');
    const rpath = '@executable_path/'+path.relative(path.dirname(binary),library);
    run('/usr/bin/xcrun',['clang','-x','c','-','-F',shared,'-framework','Electron Framework','-Xlinker','-rpath','-Xlinker',rpath,'-Wl,-sectcreate,__TEXT,__info_plist,'+plist,'-o',binary],{
      input:`#include <stdio.h>
#include <stdlib.h>
#include <errno.h>
#include <fcntl.h>
#include <arpa/inet.h>
#include <unistd.h>
extern int ElectronMain(int, char **);
static int denied(void){return errno==EPERM || errno==EACCES;}
int main(int argc,char **argv){
  ${binary === exe ? `if(!getenv("HF_FILE") || !getenv("HF_PORT")) return 64;
  if(open(getenv("HF_FILE"),O_RDONLY)>=0 || !denied())return 65;
  struct sockaddr_in addr={.sin_family=AF_INET,.sin_addr.s_addr=htonl(INADDR_LOOPBACK),.sin_port=htons(atoi(getenv("HF_PORT")))};
  int fd=socket(AF_INET,SOCK_STREAM,0);
  if(fd<0 || connect(fd,(struct sockaddr*)&addr,sizeof(addr))==0 || !denied())return 66;
  close(fd); fputs("native file and loopback denied; entering ElectronMain\\n",stderr);
  if(argc!=2) return 64;
  char *args[]={argv[0],argv[1],"--js-flags=--jitless",NULL};
  return ElectronMain(3,args);` : ''}
  return ElectronMain(argc,argv);
}`
    });
  }
  const info = path.join(dest, 'Info.plist');
  fs.copyFileSync(path.join(src, 'Info.plist'), info);
  // Launch Services reads this before ElectronMain runs. Hiding the Dock after
  // ready alone would still flash once per preflight and once per capture.
  function markAgent(plist) {
    run('/usr/bin/plutil',['-replace','LSUIElement','-bool','YES',plist]);
  }
  markAgent(info);
  run('/usr/bin/plutil', ['-replace','CFBundleIdentifier','-string','com.juggleai.jugglework.hyperframes',info]);
  for (const key of ['CFBundleName','CFBundleExecutable']) run('/usr/bin/plutil',['-replace',key,'-string','HyperFrames',info]);
  link(exe);
  fs.writeFileSync(path.join(modules,'package.json'),JSON.stringify({name:'hf-probe',version:'1.0.0',main:'hyperframes-electron-entry.cjs'}));
  for (const suffix of ['entry','worker','encode','frames']) {
    const file = `hyperframes-electron-${suffix}.cjs`;
    fs.copyFileSync(path.join(__dirname,file), path.join(modules,file));
  }
  function sign(target, inherit) {
    const ent = path.join(root, inherit ? 'child.plist' : 'parent.plist');
    const ipc = `<key>com.apple.security.temporary-exception.sbpl</key><array><string>(allow mach-register mach-lookup (global-name-regex #"^com[.]juggleai[.]jugglework[.]hyperframes[.]MachPortRendezvousServer[.][0-9]+$"))</string></array>`;
    fs.writeFileSync(ent, `<plist version="1.0"><dict><key>com.apple.security.app-sandbox</key><true/>${inherit ? '<key>com.apple.security.inherit</key><true/>' : ipc}</dict></plist>`);
    seal(target,ent);
  }
  for (const name of fs.readdirSync(path.join(src,'Frameworks'))) {
    const from = path.join(src,'Frameworks',name), to = path.join(frameworks,name.replace(/^Electron/,'HyperFrames'));
    if (name.endsWith('.app')) {
      fs.cpSync(from,to,{recursive:true,verbatimSymlinks:true});
      const bin = name.slice(0,-4).replace(/^Electron/,'HyperFrames');
      fs.unlinkSync(path.join(to,'Contents/MacOS',name.slice(0,-4)));
      run('/usr/bin/plutil',['-replace','CFBundleExecutable','-string',bin,path.join(to,'Contents/Info.plist')]);
      markAgent(path.join(to,'Contents/Info.plist'));
      link(path.join(to,'Contents/MacOS',bin));
      sign(to,true);
    }
  }
  if (signed) require('./hyperframes-encoder-package.cjs').packageEncoder(dest,identity,true);
  sign(app,false);
  if (signed && !releaseHost) {
    const contents = path.dirname(host);
    for (const dir of ['Resources','MacOS']) fs.mkdirSync(path.join(contents,dir));
    fs.writeFileSync(path.join(contents,'Info.plist'),`<plist version="1.0"><dict>
      <key>CFBundleExecutable</key><string>ProbeHost</string><key>CFBundlePackageType</key><string>APPL</string>
      <key>CFBundleIdentifier</key><string>com.juggleai.jugglework.dev.hyperframeshost</string>
      <key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1.0</string></dict></plist>`);
    run('/usr/bin/xcrun',['clang','-x','c','-','-o',path.join(contents,'MacOS/ProbeHost')],{input:'int main(void){return 64;}'});
    seal(path.dirname(contents));
    run('/usr/bin/codesign',['--verify','--strict','--deep','-R=anchor apple generic and certificate leaf[subject.OU] = "H7PDHSK3C7"',path.dirname(contents)]);
  }
  return exe;
};

if (require.main === module) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Requires macOS arm64');
  const base = path.resolve(__dirname,'../.hyperframes-dev');
  if (!fs.existsSync(base)) fs.mkdirSync(base,{mode:0o700});
  if (!fs.lstatSync(base).isDirectory() || fs.realpathSync(base) !== base) throw Error('Unexpected build directory');
  const output = path.join(base,'ProbeHost.app');
  if (fs.existsSync(output) && !process.argv.includes('--rebuild')) throw Error('Move the previous build before rebuilding');
  const root = fs.mkdtempSync(path.join(base,'stage-'));
  try {
    exports.buildHelper(root,require('electron'),'Developer ID Application:');
    const previous = path.join(base,`previous-${Date.now()}.app`);
    if (fs.existsSync(output)) fs.renameSync(output,previous);
    try { fs.renameSync(path.join(root,'ProbeHost.app'),output); }
    catch (error) { if (fs.existsSync(previous)) fs.renameSync(previous,output); throw error; }
    console.log('Signed development host (not notarized):',output);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
}
