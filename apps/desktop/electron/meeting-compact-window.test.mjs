import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import test from "node:test";
import { installMeetingCompactWindow } from "./meeting-compact-window.mjs";
class FakeWindow extends EventEmitter {
  bounds = {x:100,y:100,width:1200,height:800};
  minimized = false;
  top = false;
  visible = true;
  focused = true;
  destroyed = false;
  closeRequested = false;
  isDestroyed(){return this.destroyed;}
  getBounds(){return {...this.bounds};}
  setBounds(bounds){this.bounds={...bounds};}
  setAlwaysOnTop(top){this.top=top;}
  setVisibleOnAllWorkspaces(){}
  isMinimized(){return this.minimized;}
  isVisible(){return this.visible;}
  isFocused(){return this.focused;}
  restore(){this.minimized=false;}
  showInactive(){this.visible=true;}
  show(){this.visible=true;}
  focus(){this.focused=true;}
  hide(){this.visible=false;this.focused=false;this.emit("hide");}
  minimize(){this.minimized=true;this.emit("minimize");}
  close(){this.closeRequested=true;}
  destroy(){this.destroyed=true;this.visible=false;this.emit("closed");}
}
function setup() {
 const main=new FakeWindow(),full=new FakeWindow(),mini=new FakeWindow();
 mini.visible=false;
 const control=installMeetingCompactWindow(main,full,mini,()=>({x:1920,y:0,width:1440,height:900}));
 control.markReady();
 return {main,full,mini,control};
}
test('confirmed sharing hides full and retains bottom controls when returning to meeting', () => {
 const { full, mini, control } = setup();
 control.setSharing(true);
 assert.equal(full.visible, false);
 assert.deepEqual(mini.bounds, { x: 2330, y: 828, width: 620, height: 56 });
 assert.equal(mini.visible, true);
 control.restore();
 full.emit('focus');
 assert.equal(full.visible, true);
 assert.equal(mini.visible, true);
 control.setSharing(false);
 assert.equal(full.visible, true);
 assert.equal(mini.visible, false);
 full.emit('closed');
 assert.equal(mini.destroyed, true);
});

test('whiteboard sharing shows bottom controls without hiding the meeting', () => {
 const { full, mini, control } = setup();
 try {
   control.setSharing(true, null, true);
   assert.equal(full.visible, true);
   assert.equal(full.focused, true);
   assert.equal(mini.visible, true);
   assert.deepEqual(mini.bounds, { x: 2330, y: 828, width: 620, height: 56 });
   full.focused = false;
   control.setSharing(false);
   assert.equal(full.visible, true);
   assert.equal(full.focused, false);
   full.focus();
   full.emit('focus');
   assert.equal(mini.visible, false);
 } finally { full.emit('closed'); }
});

test('sharing uses the selected display and keeps a manually moved bar until the source changes', () => {
  const main = new FakeWindow(), full = new FakeWindow(), mini = new FakeWindow();
  const primary = { id: 1, workArea: { x: 0, y: 0, width: 1600, height: 900 } };
  const secondary = { id: 2, workArea: { x: -1440, y: 30, width: 1440, height: 850 } };
  const control = installMeetingCompactWindow(main, full, mini, () => primary.workArea, {
    getDisplay: id => [primary, secondary].find(d => d.id === id),
  });
  control.markReady();
  const first = { kind: /** @type {const} */ ('screen'), displayId: 2 };
  control.setSharing(true, first);
  assert.deepEqual(mini.bounds, { x: -1030, y: 808, width: 620, height: 56 });
  const dragged = { ...mini.bounds, x: -1200, y: 500 };
  mini.setBounds(dragged);
  control.restore();
  full.emit('focus');
  control.setSharing(true, first);
  assert.deepEqual(mini.bounds, dragged);
  control.setSharing(true, { kind: 'screen', displayId: 1 });
  assert.deepEqual(mini.bounds, { x: 490, y: 828, width: 620, height: 56 });
  assert.equal(full.visible, true, 'switching the source does not hide a reopened meeting');
  full.emit('closed');
});

test('only the current single-window lookup may move an untouched sharing bar', async () => {
  const main = new FakeWindow(), full = new FakeWindow(), mini = new FakeWindow();
  const secondary = { id: 2, workArea: { x: -1440, y: 0, width: 1440, height: 900 } };
  const queries = [];
  const control = installMeetingCompactWindow(main, full, mini, () => ({ x: 0, y: 0, width: 1600, height: 900 }), {
    getDisplay: id => id === secondary.id ? secondary : undefined,
    locateWindowDisplay: source => new Promise(resolve => { queries.push({ source, resolve }); }),
  });
  control.markReady();
  try {
    for (const windowId of ['10', '20']) control.setSharing(true, { kind: 'window', windowId });
    assert.equal(mini.visible, true, 'the bar is usable without waiting for native lookup');
    assert.deepEqual(queries.map(q => q.source.windowId), ['10', '20']);
    queries[0].resolve(2);
    await Promise.resolve();
    assert.equal(mini.bounds.x, 490, 'old source cannot move the current bar');
    queries[1].resolve(2);
    await Promise.resolve();
    assert.equal(mini.bounds.x, -1030);

    control.setSharing(true, { kind: 'window', windowId: '30' });
    const dragged = { ...mini.bounds, x: 180, y: 260 };
    mini.setBounds(dragged);
    mini.emit('move');
    queries[2].resolve(2);
    await Promise.resolve();
    assert.deepEqual(mini.bounds, dragged, 'late native lookup does not undo a drag');

    control.setSharing(true, { kind: 'window', windowId: '40' });
    mini.emit('will-move'); // User can drag back to the original bounds before the reply.
    queries[3].resolve(2);
    await Promise.resolve();
    assert.equal(mini.bounds.x, 490);

    control.setSharing(true, { kind: 'window', windowId: '50' });
    control.setSharing(false);
    queries[4].resolve(2);
    await Promise.resolve();
    assert.equal(mini.visible, false);
    assert.equal(mini.bounds.x, 490);
  } finally { full.emit('closed'); }
});

test('unplugging an unrelated display preserves a bar manually straddling two connected displays', () => {
  const main = new FakeWindow(), full = new FakeWindow(), mini = new FakeWindow();
  const screen = new EventEmitter();
  const [left, center, right] = [-1600, 0, 1600].map((x, id) => {
    const bounds = { x, y: 0, width: 1600, height: 900 };
    return { id, bounds, workArea: bounds };
  });
  let displays = [left, center, right];
  const control = installMeetingCompactWindow(main, full, mini, () => center.workArea, {
    screen, getDisplay: id => displays.find(d => d.id === id), getDisplays: () => displays,
  });
  control.markReady();
  control.setSharing(true, { kind: 'screen', displayId: right.id });
  try {
    const dragged = { ...mini.bounds, x: 1300, y: 500 };
    mini.setBounds(dragged);
    displays = [center, right];
    screen.emit('display-removed', {}, left);
    assert.deepEqual(mini.bounds, dragged);
  } finally { full.emit('closed'); }
});

test('unplugging the display occupied by the bar recovers it once without re-opening the meeting', () => {
  const main = new FakeWindow(), full = new FakeWindow(), mini = new FakeWindow();
  const screen = new EventEmitter();
  const primary = { id: 1, bounds: { x: 0, y: 0, width: 1600, height: 900 }, workArea: { x: 0, y: 0, width: 1600, height: 900 } };
  const secondary = { id: 2, bounds: { x: -1440, y: 0, width: 1440, height: 900 }, workArea: { x: -1440, y: 0, width: 1440, height: 900 } };
  let displays = [primary, secondary];
  const control = installMeetingCompactWindow(main, full, mini, () => primary.workArea, {
    screen, getDisplay: id => displays.find(d => d.id === id), getDisplays: () => displays,
  });
  control.markReady();
  control.setSharing(true, { kind: 'screen', displayId: 2 });
  assert.equal(mini.bounds.x, -1030);
  displays = [primary];
  screen.emit('display-removed', {}, secondary);
  assert.equal(mini.bounds.x, 490);
  assert.equal(full.visible, false);
  assert.equal(mini.visible, true);
  full.emit('closed');
  assert.equal(screen.listenerCount('display-removed'), 0);
});
test("minimize switches persistent windows without resizing or destroying the full window",()=>{
 const {full,mini,control}=setup(), original=full.getBounds();
 full.minimize();
 assert.equal(full.visible,false);
 assert.equal(mini.visible,true);
 assert.equal(mini.top,true);
 assert.deepEqual(mini.bounds,{x:3084,y:16,width:260,height:82});
 assert.deepEqual(full.bounds,original);
 control.restore();
 assert.equal(full.visible,true);
 assert.equal(full.minimized,false);
 assert.equal(mini.visible,false);
 assert.deepEqual(full.bounds,original);
 assert.equal(full.destroyed,false);
 assert.equal(mini.destroyed,false);
 full.emit("closed");
 assert.equal(mini.destroyed,true);
});
test("unfocused video shows mini without hiding full, focus dismisses mini",()=>{
 const {main,full,mini,control}=setup();
 full.focused=false;
 full.emit("blur");
 control.markReady();
 control.checkVisibility();
 assert.equal(control.isCompact(),true);
 assert.equal(full.visible,true);
 assert.equal(mini.visible,true);
 full.focused=true;
 full.emit("focus");
 assert.equal(mini.visible,false);
 main.minimize();
 main.hide();
 assert.equal(main.minimized,true);
 assert.equal(full.visible,true);
 assert.equal(mini.visible,false);
 full.hide();
 assert.equal(control.isCompact(),true);
 assert.equal(mini.visible,true);
 mini.hide();
 assert.equal(mini.visible,true);
 mini.visible=false;
 control.checkVisibility();
 assert.equal(mini.visible,true);
 assert.equal(full.closeRequested,false);
 full.emit("closed");
 assert.equal(main.listenerCount("hide"),0);
 assert.equal(main.listenerCount("minimize"),0);
});
test("mini waits for portal readiness and closing it routes through full-window confirmation",()=>{
 const main=new FakeWindow(),full=new FakeWindow(),mini=new FakeWindow();
 mini.visible=false;
 const control=installMeetingCompactWindow(main,full,mini,()=>({x:0,y:0,width:1440,height:900}));
 full.hide();
 assert.equal(mini.visible,false);
 control.markReady();
 assert.equal(mini.visible,true);
 let prevented=false;
 mini.emit("close",{preventDefault(){prevented=true;}});
 assert.equal(prevented,true);
 assert.equal(full.visible,true);
 assert.equal(full.closeRequested,true);
 assert.equal(mini.destroyed,false);
 full.emit("closed");
});
