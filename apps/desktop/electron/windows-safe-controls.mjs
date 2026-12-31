// Pure policy only. The host owns approval, single dispatch and UIA observation.
// Never take rules or observations from a goal, a renderer or UI text. The host
// verifies the application/window and the entire password-free tree on EACH read.
// windowId identifies a window instance; scrollEpoch advances even on scroll-back.
const actions = new Map([
  ['invoke', ['Button', 'localPreview']],
  ['fill', ['Edit', 'localDraft']],
  ['toggle', ['CheckBox', 'localOption']],
  ['choose', ['ComboBox', 'localOption']],
  ['select', ['ListItem', 'localSelection']],
  ['selectTab', ['TabItem', 'localView']],
]);

function requireSafe(ok, reason = 'CAPABILITY_DENIED') {
  if (!ok) throw Error(reason);
}

const text = s => typeof s === 'string' && s.length <= 256 && s.trim().length > 0 && !/[\p{C}\u2028\u2029]/u.test(s);
const secret = /密码|口令|密钥|令牌|验证码|凭据|银行卡|身份证|password|passcode|secret|token|credential|otp|\bpin\b/i;
const sensitive = /支付|付款|转账|购买|提交|发送|上传|删除|保存|授权|登录|安装|执行|发布|确认订单|submit|send|pay|purchase|delete|save|upload|install|authorize|signin|login|execute|publish/i;
const normalized = s => s.normalize('NFKC').replace(/\s+/g, '');
const safeLabel = s => text(s) && !secret.test(normalized(s)) && !sensitive.test(normalized(s));
const literal = s => safeLabel(s) && /^[一-龥]{1,32}$/.test(s);

function exact(record, keys) {
  requireSafe(record && Object.getPrototypeOf(record) === Object.prototype &&
    Reflect.ownKeys(record).length === keys.length && keys.every(k => Object.hasOwn(record, k)), 'INVALID_REQUEST');
}

// Adapter for a single existing capability goal. No batch, label parsing,
// coordinates, native op names or caller-supplied target descriptors.
export function safeControlRequest(packet) {
  exact(packet, ['ids', 'goal']);
  const { ids, goal } = packet;
  requireSafe(Array.isArray(ids) && ids.length === 1 && typeof goal === 'string', 'INVALID_REQUEST');
  const id = ids[0];
  requireSafe(typeof id === 'string' && /^[1-9]\d?$/.test(id), 'INVALID_REFERENCES');
  if (goal === 'selectTab') return Object.freeze({ id, op: 'selectTab' });
  requireSafe(/^act:(invoke|select|toggle=(on|off)|(?:choose|fill)=[一-龥]{1,32})$/.test(goal), 'INVALID_REQUEST');
  const [op, value] = goal.slice(4).split('=');
  if (value !== undefined) requireSafe(safeLabel(value));
  return Object.freeze(value === undefined ? { id, op } : { id, op, value });
}

function checkObservation(map) {
  requireSafe(map?.verifiedApp === true && text(map.item?.app) && text(map.windowId), 'APP_DENIED');
  requireSafe(map.passwordFree === true, 'UNSAFE_TREE');
  checkVisibleControls(map);
  requireSafe(text(map.stamp) && text(map.stableStamp) && Number.isSafeInteger(map.scrollEpoch) && map.scrollEpoch >= 0, 'MAP_CHANGED');
}

function checkVisibleControls(map) {
  requireSafe(Array.isArray(map.controls), 'UNSAFE_TREE');
  for (const c of map.controls) {
    requireSafe(c && (c.isPassword === undefined || c.isPassword === false) && !c.password && !c.sensitive &&
      !(typeof c.name === 'string' && secret.test(normalized(c.name))), 'UNSAFE_TREE');
  }
}

function unique(controls, match) {
  const hits = controls.filter(match);
  requireSafe(hits.length === 1, 'AMBIGUOUS_TARGET');
  return hits[0];
}

function stateOf(c, op) {
  switch (op) {
    case 'invoke':
      requireSafe(c.state === 'ready');
      return c.state;
    case 'fill':
      requireSafe(c.state === 'empty' && (c.value === undefined || c.value === '') && !c.readOnly);
      return c.state;
    case 'toggle':
    case 'select':
      requireSafe(['on', 'off'].includes(c.state));
      if (op === 'select' && c.selected !== undefined) requireSafe(c.selected === (c.state === 'on'));
      return c.state;
    case 'choose':
      requireSafe(Array.isArray(c.options) && c.options.includes(c.state));
      return c.state;
    case 'selectTab':
      requireSafe(typeof c.selected === 'boolean');
      return c.selected;
  }
}

function checkEffect(view, ack, stableStamp) {
  requireSafe(ack?.ok === true && ack.verified === true && ack.stableStamp === view.stableStamp &&
    view.stableStamp !== stableStamp, 'UNKNOWN_EFFECT');
}

const tabNames = new Set(['编辑','摘要','查看','常规','详细信息','性能','General','Details','Performance']);

// Native visualMap is a compact projection, not a generic authenticated map.
// The host owns window approval and the native verifier owns the full UIA tree.
// actControl is available ONLY in non-release JWChecklist/JWRequest fixtures.
export function planNativeControl(item, view, ref, op, value) {
  const { identity, role, name } = ref;
  const { stamp, stableStamp } = view;
  const list = item.app === 'JWChecklist', request = item.app === 'JWRequest';
  requireSafe(text(identity) && safeLabel(name));
  switch (op) {
    case 'selectTab':
      requireSafe(text(item.app) && !/^explorer$/i.test(item.app) && role === 'TabItem' &&
        tabNames.has(name) && ref.selected === false && value === true);
      break;
    case 'invoke':
      requireSafe(list && role === 'Button' && name === '生成预览' && value === '');
      break;
    case 'fill':
      requireSafe(list && role === 'Edit' && name === '清单标题' && literal(value));
      break;
    case 'toggle':
      requireSafe(list && role === 'CheckBox' && name === '标记' && ['on','off'].includes(value));
      break;
    case 'select':
      requireSafe(value === 'on' && ((list && role === 'ListItem' && ['普通','重要'].includes(name)) ||
        (request && role === 'RadioButton' && ['普通','紧急'].includes(name))));
      break;
    case 'choose':
      requireSafe(request && role === 'ComboBox' && name === '类别' && ['设备','软件'].includes(value));
      break;
    default: throw Error('CAPABILITY_DENIED');
  }

  function locate(next, after = false) {
    requireSafe(text(next.stamp) && text(next.stableStamp), 'MAP_CHANGED');
    checkVisibleControls(next);
    const c = unique(next.controls, x => x.identity === identity || (x.role === role && x.name === name));
    requireSafe(c.identity === identity && c.role === role && c.name === name, 'TARGET_CHANGED');
    requireSafe(c.enabled === !(after && op === 'invoke'), 'TARGET_CHANGED');
    requireSafe(Array.isArray(c.capabilities) && c.capabilities.includes('inspect'));
    if (!after || op === 'selectTab') requireSafe(c.capabilities.includes(op));
    if (op === 'choose') {
      // Native CB_SETCURSEL uses the fixed category index, not a label lookup.
      for (const options of [ref.options, c.options]) {
        requireSafe(Array.isArray(options) && options.length === 2 && options[0] === '设备' && options[1] === '软件');
      }
    }
    return c;
  }

  const before = stateOf(locate(view), op);
  if (op !== 'invoke') requireSafe(before === (op === 'selectTab' ? ref.selected : ref.state), 'MAP_CHANGED');
  const skipped = before === value;
  function verify(next, ack) {
    const c = locate(next, !skipped);
    if (skipped) requireSafe(ack === undefined && next.stableStamp === stableStamp, 'MAP_CHANGED');
    else if (op === 'selectTab') {
      // SelectTab returns only ok after native element/parent/selection checks.
      requireSafe(ack?.ok === true && next.stableStamp !== stableStamp, 'UNKNOWN_EFFECT');
    } else {
      // ActControl compares the exact title or computed preview natively before
      // returning verified + stableStamp. Neither text is echoed by visualMap.
      checkEffect(next, ack, stableStamp);
    }
    if (op === 'fill') requireSafe(c.state === 'filled' && (c.value === undefined || c.value === value), 'TARGET_CHANGED');
    else if (op !== 'invoke') requireSafe(stateOf(c, op) === value, 'TARGET_CHANGED');
  }
  return Object.freeze({ identity, stamp, skipped, verify });
}

export function notepadFormat(c) {
  if (!['Button', 'CheckBox'].includes(c.role) || !text(c.name)) return;
  if (/^(Bold|加粗|粗体)( ?\(Ctrl\+B\))?$/.test(c.name)) return 'bold';
  if (/^(Italic|斜体)( ?\(Ctrl\+I\))?$/.test(c.name)) return 'italic';
  if (/^(Strikethrough|删除线)( ?\(Ctrl\+Shift\+X\))?$/.test(c.name)) return 'strike';
}

// Additional guard for the host's approved viewControl path only. Native task
// maps carry no generic app/tree attestation. Never promote one to a general map.
export function planNotepadToggle(item, view, ref, value) {
  const kind = notepadFormat(ref);
  requireSafe(typeof item.app === 'string' && /^notepad$/i.test(item.app) && kind);
  requireSafe(['on', 'off'].includes(value));
  return planView(view, ref, value, kind, 'toggle', notepadFormat);
}

// ListItem here is a toolbar binding verified by ViewControl.cs, never a
// generic list selection. No real app is approved for act:select/act:choose.
export function paintKind(c) {
  if (!text(c.name)) return;
  if (c.role === 'Slider' && /^(Zoom( level| slider)?|缩放(级别|滑块|比例)?)$/i.test(c.name)) return 'zoom';
  if (['Button','RadioButton','CheckBox','ListItem'].includes(c.role) &&
      /^(Pencil|Eraser|Color picker|Magnifier|Brush|Fill with color|铅笔|橡皮擦|取色器|放大镜|画笔|用颜色填充)$/.test(c.name)) return 'tool';
}

const zoomNumber = s => typeof s === 'string' && /^-?\d{1,6}(?:\.\d{1,17})?$/.test(s) && +s >= -100 && +s <= 100000;

export function planPaintView(item, view, ref, value) {
  const kind = paintKind(ref);
  requireSafe(typeof item.app === 'string' && /^mspaint$/i.test(item.app) && kind);
  requireSafe(kind === 'zoom' ? ['up','down'].includes(value) : value === 'on');
  return planView(view, ref, value, kind, kind === 'zoom' ? 'zoom' : 'select', paintKind);
}

function planView(view, ref, value, kind, op, classify) {
  const { identity, role, name, state } = ref;
  requireSafe(text(identity));
  const skipped = state === value;
  const { stamp, stableStamp } = view;

  function locate(next, expected) {
    requireSafe(text(next.stamp) && text(next.stableStamp), 'MAP_CHANGED');
    checkVisibleControls(next);
    const c = unique(next.controls, x => x.identity === identity ||
      (classify(x) === kind && (kind !== 'tool' || x.name === name)));
    requireSafe(c.identity === identity && c.role === role && c.name === name && c.enabled === true, 'TARGET_CHANGED');
    requireSafe(Array.isArray(c.capabilities) && c.capabilities.includes('inspect'));
    if (op === 'zoom') {
      requireSafe(zoomNumber(c.state) && c.state === expected, 'STATE_MISMATCH');
      requireSafe(c.capabilities.includes('view') && Array.isArray(c.options) && c.options.length > 0 &&
        c.options.every(x => x === 'up' || x === 'down') && new Set(c.options).size === c.options.length);
    } else {
      requireSafe(stateOf(c, op) === expected, 'STATE_MISMATCH');
      // ViewBinding.Switch exposes no goals once a Paint tool is selected.
      if (op === 'select' && expected === 'on') requireSafe(Array.isArray(c.options) && !c.options.length && !c.capabilities.includes('view'));
    }
    return c;
  }
  const c = locate(view, state);
  if (!skipped) requireSafe(c.capabilities.includes('view') && Array.isArray(c.options) && c.options.includes(value));

  function verifyState(next, result = value) { locate(next, result); }
  function verifyAck(ack) {
    // RangeValue.SmallChange and the exact goal are private to native Reached.
    // Bind its verified numeric result to both independent map reads.
    const result = ack?.state;
    if (op === 'zoom') requireSafe(zoomNumber(result) && (value === 'up' ? +result > +state : +result < +state), 'STATE_MISMATCH');
    else requireSafe(result === value, 'STATE_MISMATCH');
    return result;
  }
  function verify(next, ack) {
    const result = skipped ? value : verifyAck(ack);
    verifyState(next, result);
    if (skipped) requireSafe(ack === undefined && next.stableStamp === stableStamp, 'MAP_CHANGED');
    else checkEffect(next, ack, stableStamp);
    return last => verifyState(last, result);
  }
  return Object.freeze({ identity, stamp, value, kind, skipped, verify, verifyAck, verifyState });
}

// Each trusted rule pins one audited app/role/name/op/effect. Only explicitly
// reviewed draft literals and dropdown values are accepted. UIA patterns alone
// never confer permission. Snapshot the policy so later caller edits cannot widen it.
export function createSafeControls(rules = []) {
  const policy = rules.map(rule => {
    const { app, role, name, op, effect, values = [] } = rule;
    const spec = actions.get(op);
    requireSafe(spec && role === spec[0] && effect === spec[1] && text(app) && safeLabel(name));
    requireSafe(Array.isArray(values) && values.every(literal));
    return { app, role, name, op, values: [...values] };
  });

  return function planSafeControl(map, request) {
    const op = request?.op;
    const takesValue = ['fill', 'toggle', 'choose'].includes(op);
    exact(request, takesValue ? ['id', 'op', 'value'] : ['id', 'op']);
    const { id } = request;
    requireSafe(actions.has(op) && typeof id === 'string' && /^[1-9]\d?$/.test(id));
    checkObservation(map);
    const { windowId, scrollEpoch, stamp, stableStamp } = map;
    const { app, title } = map.item;
    const { identity, role, name, options } = unique(map.controls, c => c.id === id);
    const choices = op === 'choose' && Array.isArray(options) ? [...options] : null;
    requireSafe(text(identity) && safeLabel(name));
    const matches = policy.filter(r => r.app === app && r.role === role && r.name === name && r.op === op);
    requireSafe(matches.length === 1);
    const { values } = matches[0];
    const value = takesValue ? request.value : op === 'select' ? 'on' : op === 'selectTab' ? true : '';
    if (op === 'toggle') requireSafe(['on', 'off'].includes(value));
    if (op === 'fill' || op === 'choose') requireSafe(literal(value) && values.includes(value));

    function locate(view, after = false) {
      checkObservation(view);
      requireSafe(view.item.app === app && view.item.title === title && view.windowId === windowId, 'WINDOW_CHANGED');
      requireSafe(view.scrollEpoch === scrollEpoch, 'SCROLL_INVALIDATED');
      const c = unique(view.controls, x => x.identity === identity || (x.role === role && x.name === name));
      requireSafe(c.identity === identity && c.role === role && c.name === name, 'TARGET_CHANGED');
      if (!after) {
        requireSafe(view.stamp === stamp && view.stableStamp === stableStamp, 'MAP_CHANGED');
        requireSafe(c.enabled === true && Array.isArray(c.capabilities) && c.capabilities.includes(op));
      }
      if (op === 'choose') {
        requireSafe(choices && Array.isArray(c.options) && choices.length === c.options.length &&
          choices.every((x, i) => safeLabel(x) && x === c.options[i]) &&
          new Set(choices).size === choices.length && choices.includes(value));
      }
      return c;
    }

    const before = stateOf(locate(map), op);
    const skipped = before === value;
    function revalidate(view) {
      requireSafe(stateOf(locate(view), op) === before, 'TARGET_CHANGED');
      return true;
    }

    // The native verifier must compare the actual draft text and confirm the
    // local preview, not merely acknowledge a successful UIA method call.
    function verify(view, ack) {
      try {
        if (skipped) revalidate(view);
        else {
          const c = locate(view, true);
          checkEffect(view, ack, stableStamp);
          if (op === 'invoke') requireSafe(c.enabled === false && ack.previewVerified === true, 'READ_MISMATCH');
          else {
            requireSafe(c.enabled === true, 'TARGET_CHANGED');
            if (op === 'fill') requireSafe(c.state === 'filled' && c.value === value, 'READ_MISMATCH');
            else requireSafe(stateOf(c, op) === value, 'READ_MISMATCH');
          }
        }
        return { ok: true, verified: true, skipped, retry: false };
      } catch (error) {
        return { ok: false, reason: error.message, mayHaveExecuted: !skipped, retry: false, reobserve: true };
      }
    }
    return Object.freeze({ app, windowId, identity, role, name, op, value, stamp, skipped, revalidate, verify });
  };
}
