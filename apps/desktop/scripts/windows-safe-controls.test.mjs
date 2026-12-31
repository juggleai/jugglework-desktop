import test from 'node:test';
import assert from 'node:assert/strict';
import { createSafeControls, safeControlRequest, planPaintView, planNativeControl } from '../electron/windows-safe-controls.mjs';

// Synthetic observations only. No Electron, native bridge or live windows.
test('画图工具仅经 view 选中，真实应用不给通用列表或下拉授权',()=>{
  const item={app:'mspaint'};
  const tool={role:'ListItem',name:'铅笔',identity:'t',enabled:true,state:'off',options:['on'],capabilities:['inspect','view']};
  const view={stamp:'a',stableStamp:'b',controls:[tool]};
  const plan=planPaintView(item,view,tool,'on');
  plan.verify({stamp:'c',stableStamp:'d',controls:[{...tool,state:'on',options:[],capabilities:['inspect']}]},
    {ok:true,verified:true,state:'on',stableStamp:'d'});
  for(const [role,name,op,value,state,options] of [['ListItem','重要','select','on','off',['on']],['ComboBox','类别','choose','软件','设备',['设备','软件']]]){
    const c={...tool,role,name,state,options,capabilities:['inspect','view',op]},map={...view,controls:[c]};
    assert.throws(()=>planPaintView(item,map,c,value));
    assert.throws(()=>planNativeControl(item,map,c,op,value));
  }
});
test('缩放下调使用原生数值回读，拒绝反向、未验证或与地图不符的结果',()=>{
  const slider={role:'Slider',name:'Zoom level',identity:'z',enabled:true,state:'12.5',options:['down'],capabilities:['inspect','view']};
  const plan=planPaintView({app:'MSPaint'},{stamp:'a',stableStamp:'b',controls:[slider]},slider,'down');
  const after={stamp:'c',stableStamp:'d',controls:[{...slider,state:'12',options:['up','down']}]};
  const ack={ok:true,verified:true,state:'12',stableStamp:'d'};
  plan.verify(after,ack)(after);
  for(const diff of [{state:'13'},{state:'11'},{state:12},{verified:false},{stableStamp:'e'}])assert.throws(()=>plan.verify(after,{...ack,...diff}));
});
const cases = [
  ['Button', '生成预览', 'localPreview', 'act:invoke', {state:'ready'}, {enabled:false}],
  ['Edit', '清单标题', 'localDraft', 'act:fill=验收清单', {state:'empty'}, {state:'filled', value:'验收清单'}],
  ['CheckBox', '标记', 'localOption', 'act:toggle=on', {state:'off'}, {state:'on'}],
  ['ComboBox', '类别', 'localOption', 'act:choose=软件', {state:'设备', options:['设备','软件']}, {state:'软件'}],
  ['ListItem', '重要', 'localSelection', 'act:select', {state:'off', selected:false}, {state:'on', selected:true}],
  ['TabItem', '摘要', 'localView', 'selectTab', {selected:false}, {selected:true}],
];

function fixture(index = 2) {
  const [role, name, effect, goal, initial, result] = cases[index];
  const request = safeControlRequest({ids:['1'], goal});
  const rule = {app:'Fixture', role, name, effect, op:request.op, values:['验收清单','软件']};
  const plan = createSafeControls([rule]);
  const control = {id:'1', identity:'uia-A', role, name, enabled:true, capabilities:[request.op], ...structuredClone(initial)};
  const before = {item:{app:'Fixture', title:'Local'}, verifiedApp:true, windowId:'window-1', passwordFree:true,
    stamp:'map1', stableStamp:'tree1', scrollEpoch:0, controls:[control]};
  const after = {...structuredClone(before), stamp:'map2', stableStamp:'tree2'};
  Object.assign(after.controls[0], {id:'8'}, result);
  const ack = {ok:true, verified:true, stableStamp:'tree2', previewVerified:true};
  return {before, after, control, ack, request, rule, plan, bound:plan(before, request)};
}

for (const [i, [role]] of cases.entries()) {
  test(`${role}: verify the same identity even if renumbered; reject ack alone`, () => {
    const {bound, before, after, ack} = fixture(i);
    assert.ok(Object.isFrozen(bound));
    assert.equal(bound.revalidate(before), true);
    assert.deepEqual(bound.verify(after, ack), {ok:true, verified:true, skipped:false, retry:false});
    assert.equal(bound.verify(after, {...ack, verified:false}).ok, false);
    assert.equal(bound.verify(after, {...ack, stableStamp:'other'}).ok, false);
    const unchanged = {...after, controls:before.controls};
    assert.deepEqual(bound.verify(unchanged, ack), {
      ok:false, reason:'READ_MISMATCH', mayHaveExecuted:true, retry:false, reobserve:true,
    });
  });
}

test('empty policy, unverified app, different app or conflicting policy fail closed', () => {
  const {before, plan, request, rule} = fixture();
  assert.throws(() => createSafeControls()(before, request));
  assert.throws(() => createSafeControls([rule, rule])(before, request));
  assert.throws(() => plan({...before, verifiedApp:undefined}, request));
  assert.throws(() => plan({...before, item:{app:'Other'}}, request));
  assert.throws(() => plan(before, {...request, verifiedApp:true, rules:[rule]}));
});

test('strict single-goal adapter rejects coordinates, scripting, batches and sensitive input', () => {
  for (const goal of ['act:fill=密码','act:fill=密钥','act:fill=标题\n','act:fill=js()','act:toggle=on,invoke',
    'act:choose=支付','act:invoke=提交','click:1,2','script','act:selectTab']) {
    assert.throws(() => safeControlRequest({ids:['1'], goal}));
  }
  for (const extra of [{ids:['1','2']}, {ids:[1]}, {x:1,y:2}, {script:'run'}, {identity:'other'}]) {
    assert.throws(() => safeControlRequest({ids:['1'], goal:'act:invoke', ...extra}));
  }
  const {plan, before, request} = fixture();
  for (const extra of [{op:'click'}, {value:'on;run'}, {x:1}, {script:'run'}]) {
    assert.throws(() => plan(before, {...request, ...extra}));
  }
});

test('only reviewed local effects; button requires affirmative preview evidence', () => {
  const {rule, bound, after, ack} = fixture(0);
  for (const name of ['提交','发 送','删除','Save','Ｐａｙ','上传','授权']) {
    assert.throws(() => createSafeControls([{...rule, name}]));
  }
  assert.throws(() => createSafeControls([{...rule, effect:'submit'}]));
  assert.throws(() => createSafeControls([{...rule, role:'Edit'}]));
  assert.equal(bound.verify(after, {...ack, previewVerified:undefined}).ok, false);
});

test('reject passwords anywhere, including newly appearing siblings', () => {
  const {before, plan, request, after, bound, ack} = fixture();
  assert.throws(() => plan({...before, passwordFree:undefined}, request), /UNSAFE_TREE/);
  for (const sibling of [{isPassword:true}, {name:'Password'}, {sensitive:true}]) {
    assert.throws(() => plan({...before, controls:[...before.controls,sibling]}, request), /UNSAFE_TREE/);
    assert.equal(bound.verify({...after, controls:[...after.controls,sibling]}, ack).reason, 'UNSAFE_TREE');
  }
});

test('ambiguous number, identity or role/name is never resolved by first match', () => {
  const {before, plan, request, after, bound, ack} = fixture();
  for (const other of [{id:'1'}, {identity:'uia-A'}, {role:'CheckBox',name:'标记'}]) {
    assert.throws(() => plan({...before, controls:[...before.controls,other]}, request), /AMBIGUOUS_TARGET/);
    if (!other.id) assert.equal(bound.verify({...after, controls:[...after.controls,other]}, ack).ok, false);
  }
});

test('scroll invalidates even identical snapshots, including skipped actions', () => {
  const {plan, request, before, after, bound, ack} = fixture();
  assert.throws(() => plan({...before, scrollEpoch:undefined}, request));
  assert.throws(() => bound.revalidate({...before, scrollEpoch:2}), /SCROLL_INVALIDATED/);
  assert.equal(bound.verify({...after, scrollEpoch:2}, ack).reason, 'SCROLL_INVALIDATED');
  const skip = plan(after, {...request, id:'8'});
  assert.equal(skip.skipped, true);
  assert.equal(skip.verify(after).ok, true);
  assert.equal(skip.verify({...after, scrollEpoch:1}).ok, false);
});

test('recheck window, stamp, target, enabled state, pattern and precondition before dispatch', () => {
  const {before, bound, control, after, ack} = fixture();
  for (const patch of [{windowId:'another'}, {stamp:'other'}, {stableStamp:'other'}, {verifiedApp:false}]) {
    assert.throws(() => bound.revalidate({...before, ...patch}));
  }
  for (const patch of [{identity:'new'}, {name:'other'}, {enabled:false}, {capabilities:[]}, {state:'on'}]) {
    assert.throws(() => bound.revalidate({...before, controls:[{...control, ...patch}]}));
  }
  assert.equal(bound.verify({...after, windowId:'another'}, ack).ok, false);
  after.controls[0].identity = 'new';
  assert.equal(bound.verify(after, ack).ok, false);
});

test('no overwrite, unreviewed literal or generic filled marker', () => {
  const {rule, request, before, plan, control, after, bound, ack} = fixture(1);
  rule.values.push('新增');
  assert.throws(() => plan(before, {...request, value:'新增'}));
  for (const patch of [{state:'filled'}, {value:'已有内容'}, {readOnly:true}, {isPassword:true}]) {
    assert.throws(() => plan({...before, controls:[{...control,...patch}]}, request));
  }
  after.controls[0].value = '不同内容';
  assert.equal(bound.verify(after, ack).ok, false);
  delete after.controls[0].value;
  assert.equal(bound.verify(after, ack).ok, false);
});

test('dropdown options are snapshotted, unique and independently allowed', () => {
  const {before, control, request, plan, bound} = fixture(3);
  assert.throws(() => plan(before, {...request, value:'设备'}));
  control.options.push('其他');
  assert.throws(() => bound.revalidate(before));
  control.options.push('软件');
  assert.throws(() => plan(before, request));
});
