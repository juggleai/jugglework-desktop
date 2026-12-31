import {randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';

const maxBytes=1024*1024;
function check(ok){if(!ok)throw Error('WINDOWS_TRUST_DENIED');}
function validKey(value){
  return typeof value==='string' && value.length<=4096 && value.trim().length>0 && !value.includes('\0');
}
function capabilityFor(app){
  if(typeof app==='string'){
    if(/^notepad$/i.test(app))return 'format';
    if(/^(ms)?paint$/i.test(app))return 'zoom';
  }
  throw Error('WINDOWS_TRUST_INVALID_APP');
}
function validate({scope,app,identity,capability}){
  check(validKey(scope) && validKey(identity) && capabilityFor(app)===capability);
}

function replaceFile(file,data){
  const temp=`${file}.${randomUUID()}.tmp`;
  const fd=openSync(temp,'wx',0o600);
  try{
    try{
      writeFileSync(fd,data);
      fsyncSync(fd);
    }finally{closeSync(fd);}
    renameSync(temp,file);
  }catch(error){
    try{unlinkSync(temp);}catch{} // Never remove the previous policy on failure.
    throw error;
  }
}

// The main process supplies its private userData directory and binds scope to
// the current account, organization and workspace. No live grants are cached.
export function createWindowsTrust({dir,safeStorage}){
  check(isAbsolute(dir));
  const file=join(dir,'windows-trust.bin');
  function read(){
    check(safeStorage?.isEncryptionAvailable()===true);
    const stat=lstatSync(file,{throwIfNoEntry:false});
    if(!stat)return [];
    check(stat.isFile() && stat.size>0 && stat.size<=maxBytes);
    const text=safeStorage.decryptString(readFileSync(file));
    check(typeof text==='string' && text.length<=maxBytes);
    const policy=JSON.parse(text);
    check(policy?.version===1 && Array.isArray(policy.entries) && Object.keys(policy).length===2);
    const seen=new Set();
    for(const entry of policy.entries){
      check(['scope','app','identity','capability'].every(k=>Object.hasOwn(entry,k)) && Object.keys(entry).length===4);
      validate(entry);
      const key=JSON.stringify([entry.scope,entry.capability]);
      check(!seen.has(key));
      seen.add(key);
    }
    return policy.entries;
  }
  function save(entries){
    const text=JSON.stringify({version:1,entries});
    check(text.length<=maxBytes);
    const data=safeStorage.encryptString(text);
    check(Buffer.isBuffer(data) && data.length>0 && data.length<=maxBytes);
    mkdirSync(dir,{recursive:true,mode:0o700});
    replaceFile(file,data);
  }
  return {
    allowed(scope,app,identity,capability){
      try{
        validate({scope,app,identity,capability});
        return read().some(e=>e.scope===scope && e.capability===capability && e.identity===identity);
      }catch{return false;}
    },
    remember(scope,app,identity,capability){
      const entry={scope,app,identity,capability};
      validate(entry);
      // Each capability belongs to exactly one app; replace any stale identity.
      const entries=read().filter(e=>e.scope!==scope || e.capability!==capability);
      save([...entries,entry]);
    },
    listStrict(scope){
      check(validKey(scope));
      return read().filter(e=>e.scope===scope).map(({app,capability})=>({app,capability}));
    },
    list(scope){
      if(!validKey(scope))return [];
      try{return read().filter(e=>e.scope===scope).map(({app,capability})=>({app,capability}));}
      catch{return [];}
    },
    revoke(scope,app){
      check(validKey(scope));
      const capability=app===undefined?undefined:capabilityFor(app);
      const entries=read();
      const kept=entries.filter(e=>e.scope!==scope || (capability!==undefined && e.capability!==capability));
      if(kept.length!==entries.length)save(kept);
    },
  };
}
