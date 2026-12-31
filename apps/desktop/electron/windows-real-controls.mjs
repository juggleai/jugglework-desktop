// Only for approved control+plan snapshots. Native Verify/Describe own window,
// process, complete tree and action checks. These are NOT visualMap attestations.
export class RealControlError extends Error {}
function guard(ok, reason = 'ACTION_DENIED') {
  if (!ok) throw new RealControlError(reason);
}

const text = s => typeof s === 'string' && s.trim() && !/[\p{C}\u2028\u2029]/u.test(s);
const normalize = s => s.normalize('NFKC').replace(/[\s\p{P}\p{Cf}]+/gu, '');
const secret = /密码|口令|密钥|令牌|验证码|凭据|银行卡|身份证|password|passwd|passcode|secret|token|credential|otp|\bpin\b|redacted/i;
const risky = /支付|付款|转账|购买|提交|发送|上传|删除|保存|授权|登录|安装|执行|发布|确认订单|submit|send|pay|purchase|delete|save|upload|install|authorize|signin|login|execute|publish/i;
const safe = s => typeof s === 'string' && !secret.test(normalize(s)) && !risky.test(normalize(s));

export function safeDraft(value) {
  return typeof value === 'string' && /^[\u3400-\u4dbf\u4e00-\u9fff、。，！？：； ]{1,507}$/u.test(value) &&
    /[\u3400-\u4dbf\u4e00-\u9fff]/u.test(value) && safe(value);
}

export function calculatorButton(key) {
  guard(typeof key === 'string' && /^[0-9+*/=-]$/.test(key));
  return ({'+':'plus','-':'minus','*':'multiply','/':'divide','=':'equal'}[key] ?? 'num'+key)+'Button';
}

function locate(view, button) {
  guard(text(view.stamp) && Array.isArray(view.elements), 'OBSERVE_FAILED');
  const ids = new Set(), identities = new Set();
  let target;
  for (const c of view.elements) {
    guard(c && typeof c.name === 'string' && !secret.test(normalize(c.name)) &&
      (c.automationId === undefined || (typeof c.automationId === 'string' && !secret.test(normalize(c.automationId)))) &&
      !c.password && !c.sensitive && (c.isPassword === undefined || c.isPassword === false), 'UNSAFE_TREE');
    guard(text(c.id) && !ids.has(c.id), 'TARGET_NOT_UNIQUE');
    ids.add(c.id);
    if (c.identity !== undefined) {
      guard(text(c.identity) && !identities.has(c.identity), 'TARGET_NOT_UNIQUE');
      identities.add(c.identity);
    }
    if (button ? c.automationId === button : c.role === 'Document') {
      guard(!target, 'TARGET_NOT_UNIQUE');
      target = c;
    }
  }
  guard(target?.identity && target.role === (button ? 'Button' : 'Document'), 'TARGET_NOT_UNIQUE');
  guard(safe(target.name) && safe(target.automationId) && (target.enabled === undefined || target.enabled === true) &&
    !target.offscreen && !target.isOffscreen && Array.isArray(target.actions));
  if (button) {
    guard(text(target.name) && target.actions.includes('invoke'));
    guard(!view.elements.some(c => c !== target && c.role === 'Button' && c.name === target.name), 'TARGET_NOT_UNIQUE');
    guard(typeof view.calculatorExpression === 'string' && safe(view.calculatorExpression) &&
      typeof view.calculatorDisplay === 'string' && /^-?\d{1,12}$/.test(view.calculatorDisplay), 'DISPLAY_MISMATCH');
  } else {
    guard(view.foreground === true && target.focused === true, 'FOCUS_LOST');
    guard(!target.readOnly && !target.isReadOnly && text(target.documentStamp), 'READBACK_FAILED');
  }
  return target;
}

export function planRealControl(app, item, view, step) {
  const {op, key, expected, text: value} = step;
  const invoke = op === 'invoke';
  guard(typeof item.app === 'string' && text(item.title) && safe(item.title), 'APP_DENIED');
  if (invoke) {
    guard(app === 'calculator' && /^(CalculatorApp|Calculator)$/i.test(item.app), 'APP_DENIED');
    guard(step.button === calculatorButton(key) && typeof expected === 'string' && /^-?\d{1,12}$/.test(expected));
  } else {
    const fixture = process.env.JW_CUA_FIXTURE_PATH && item.app === 'JWControlFixture';
    guard(op === 'type' && app === 'notepad' && (/^notepad$/i.test(item.app) || fixture), 'APP_DENIED');
    guard(safeDraft(value), 'INVALID_TEXT');
  }
  const button = invoke ? step.button : undefined;
  const before = locate(view, button);
  const {identity, automationId, name, documentStamp} = before;
  const {stamp, calculatorExpression, calculatorDisplay} = view;
  guard(before.actions.includes(op));
  if (!invoke) guard(before.empty === true && (before.value === undefined || before.value === ''), 'NOT_EMPTY_OR_FOCUS_LOST');

  function verifyState(next) {
    const after = locate(next, button);
    guard(after.identity === identity && after.automationId === automationId, 'TARGET_CHANGED');
    if (invoke) {
      guard(after.name === name, 'TARGET_CHANGED');
      guard(next.calculatorDisplay === expected, 'DISPLAY_MISMATCH');
      if (!/\d/.test(key)) guard(next.calculatorExpression !== calculatorExpression, 'EXPRESSION_UNCHANGED');
      // A digit can leave both display and tree unchanged (e.g. initial zero).
      if (expected !== calculatorDisplay || next.calculatorExpression !== calculatorExpression)
        guard(next.stamp !== stamp, 'READBACK_FAILED');
    } else {
      guard(after.empty === false && next.stamp !== stamp && after.documentStamp !== documentStamp &&
        (after.value === undefined || after.value === value), 'READBACK_FAILED');
    }
    return after;
  }
  function verify(next) {
    const after = verifyState(next);
    // Only the immediate typedIdentity + typedText snapshot checks exact
    // writable editor contents natively before returning verifiedTitle.
    if (!invoke) guard(text(next.verifiedTitle) && safe(next.verifiedTitle), 'READBACK_FAILED');
    const verifiedDocument = after.documentStamp, expression = next.calculatorExpression;
    return final => {
      const current = verifyState(final);
      guard(invoke ? final.calculatorExpression === expression : current.documentStamp === verifiedDocument, 'READBACK_FAILED');
    };
  }
  return {target: before, postType: invoke ? undefined : {typedIdentity: identity, typedText: value}, verify};
}
