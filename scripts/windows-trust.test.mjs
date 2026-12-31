import test from 'node:test';
import assert from 'node:assert/strict';
import {linkSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createWindowsTrust} from '../apps/desktop/electron/windows-trust.mjs';

const scope='user/org/workspace';
const note=[scope,'Notepad','note-id','format'];
const paint=[scope,'Paint','paint-id','zoom'];

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'jw-windows-trust-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  // Opaque handles stand in for DPAPI ciphertext; unknown bytes fail decryption.
  const vault=new Map();
  const safeStorage={
    isEncryptionAvailable:()=>true,
    encryptString(text){
      const key=randomUUID();
      vault.set(key,text);
      return Buffer.from(key);
    },
    decryptString(data){
      const key=data.toString();
      if(!vault.has(key))throw Error('bad ciphertext');
      return vault.get(key);
    },
  };
  const open=()=>createWindowsTrust({dir,safeStorage});
  return {dir,file:join(dir,'windows-trust.bin'),safeStorage,open,trust:open()};
}

test('persistent approvals bind identity and scope; list exposes only app and capability',t=>{
  const {trust,open,file,safeStorage}=fixture(t);
  assert.equal(trust.allowed(...note),false);
  trust.remember(...note);
  const bytes=readFileSync(file);
  assert.equal(bytes.includes(scope),false);
  assert.equal(bytes.includes('note-id'),false);
  assert.deepEqual(JSON.parse(safeStorage.decryptString(bytes)).entries,[{scope,app:'Notepad',identity:'note-id',capability:'format'}]);
  const next=open();
  assert.equal(next.allowed(...note),true);
  assert.equal(next.allowed('other',...note.slice(1)),false);
  next.remember(scope,'notepad','new-id','format');
  assert.equal(trust.allowed(...note),false);
  assert.equal(trust.allowed(scope,'Notepad','new-id','format'),true);
  assert.deepEqual(trust.list(scope),[{app:'notepad',capability:'format'}]);
});

test('app and scope revocation preserve unrelated approvals',t=>{
  const {trust,open}=fixture(t);
  trust.remember(...note);
  trust.remember(...paint);
  trust.remember('other',...paint.slice(1));
  assert.equal(trust.allowed(scope,'mspaint','paint-id','zoom'),true);
  trust.revoke(scope,'mspaint');
  assert.equal(trust.allowed(...paint),false);
  assert.equal(trust.allowed(...note),true);
  trust.revoke(scope);
  assert.deepEqual(open().list(scope),[]);
  assert.equal(open().allowed('other',...paint.slice(1)),true);
});

test('invalid keys, apps and capability combinations cannot grant or revoke',t=>{
  const {trust}=fixture(t);
  trust.remember(...note);
  for(const bad of ['',null,{},'  ',42,'a\0b']){
    assert.throws(()=>trust.revoke(bad));
    assert.throws(()=>trust.revoke(scope,bad));
    for(const index of [0,1,2,3]){
      const args=[...note];
      args[index]=bad;
      assert.equal(trust.allowed(...args),false);
      assert.throws(()=>trust.remember(...args));
    }
  }
  for(const [app,cap] of [['Calculator','format'],['Notepad','zoom'],['Paint','format'],['Paint','tool'],['Notepad','type']]){
    assert.equal(trust.allowed(scope,app,'note-id',cap),false);
    assert.throws(()=>trust.remember(scope,app,'note-id',cap));
  }
  assert.equal(trust.allowed(...note),true);
});

test('unavailable encryption denies reads; failed updates preserve the previous file',t=>{
  const {trust,safeStorage,file}=fixture(t);
  trust.remember(...note);
  const before=readFileSync(file);
  safeStorage.isEncryptionAvailable=()=>false;
  assert.equal(trust.allowed(...note),false);
  assert.deepEqual(trust.list(scope),[]);
  assert.throws(()=>trust.remember(...paint));
  assert.throws(()=>trust.revoke(scope));
  safeStorage.isEncryptionAvailable=()=>true;
  safeStorage.encryptString=()=>{throw Error('locked');};
  assert.throws(()=>trust.remember(...paint));
  assert.deepEqual(readFileSync(file),before);
  assert.equal(trust.allowed(...paint),false);
});

test('reject the entire corrupt policy without silently overwriting it',t=>{
  const {trust,safeStorage,file}=fixture(t);
  const entry={scope,app:'Notepad',identity:'note-id',capability:'format'};
  const encode=entries=>safeStorage.encryptString(JSON.stringify({version:1,entries}));
  for(const bytes of [Buffer.from('broken'),safeStorage.encryptString('{'),encode([entry,entry]),
    encode([entry,{...entry,app:'Shell'}]),encode([{...entry,token:'unexpected'}])]){
    writeFileSync(file,bytes);
    assert.equal(trust.allowed(...note),false);
    assert.deepEqual(trust.list(scope),[]);
    assert.throws(()=>trust.remember(...paint));
    assert.deepEqual(readFileSync(file),bytes);
  }
});

test('updates replace the file rather than rewriting the previous inode',t=>{
  const {trust,dir,file}=fixture(t);
  trust.remember(...note);
  const old=join(dir,'old.bin');
  linkSync(file,old);
  const before=readFileSync(old);
  trust.remember(...paint);
  assert.deepEqual(readFileSync(old),before);
  assert.notDeepEqual(readFileSync(file),before);
  assert.equal(readdirSync(dir).length,2);
});
