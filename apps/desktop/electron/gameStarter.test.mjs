import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createStarterPicker} from './gameStarter.mjs';

const root=fileURLToPath(new URL('../../../modules/juggleGame/',import.meta.url));
const entries=['block-gem-clear','star-pop-together','candy-blocks','classic-sudoku-pro'].map(id=>({id,title:id,version:'1',sha256:id}));
const picker=createStarterPicker(root,()=>({catalog:async()=>entries,resolve:async id=>({entry:entries.find(t=>t.id===id),files:new Map()})}));

test('distinguishes group tapping and placement; honors explicit choices',async()=>{
  const brief='方块消除：点击相邻同色方块组，重力下落、列合并';
  assert.equal((await picker.search(brief,1))[0].id,'candy-blocks');
  assert.equal((await picker.pick({brief})).templateId,'candy-blocks');
  assert.equal((await picker.pick({brief:'拼块消行'})).templateId,'block-gem-clear');
  assert.equal((await picker.pick({brief:'做数独'})).templateId,'classic-sudoku-pro');
  assert.deepEqual(await picker.pick({brief,templateId:'blank'}),{});
  await assert.rejects(picker.pick({brief,templateId:'candy-blocks',version:'2'}));
});

test('no unrelated starter for weak matches or unavailable packs',async()=>{
  assert.equal((await picker.pick({brief:'创作一个独特的休闲游戏'})).templateId,undefined);
  const offline=createStarterPicker(root,()=>({catalog:async()=>{throw Error('offline')}}));
  assert.equal((await offline.pick({brief:'方块消除'})).fallbackReason,'catalog-unavailable');
  assert.equal((await offline.pick({brief:'打砖块'})).templateId,'arkanoid-blocks');
  const broken=createStarterPicker(root,()=>({catalog:async()=>entries,resolve:async()=>{throw Error('invalid')}}));
  assert.equal((await broken.pick({brief:'数独'})).fallbackReason,'verified-pack-unavailable');
});
