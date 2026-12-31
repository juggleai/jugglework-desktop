/** @jsxImportSource react */
import { expect, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import { WindowsComputerUseConfig } from "../src/react-app/domains/settings/windows-computer-use-config";
import { t } from "../src/i18n";
import { JUGGLEWORK_EXTENSION_CATALOG } from '../src/app/constants';

test('Computer Use keeps one title and isolates Mac permissions, copy and fallback from Windows', () => {
  const original=Object.getOwnPropertyDescriptor(globalThis,'window');
  try {
    for(const platform of ['darwin','windows','darwin']) {
      Object.defineProperty(globalThis,'window',{configurable:true,value:{__JUGGLEWORK_ELECTRON__:{meta:{platform}}}});
      const matches=JUGGLEWORK_EXTENSION_CATALOG.filter(e=>e.id==='computer-use');
      expect(matches).toHaveLength(1);
      const entry=matches[0]!;
      expect(entry.name).toBe('Computer Use');
      const m=entry.extensionManifest!;
      if(platform==='windows') {
        expect(entry.description).toContain('Windows');
        expect(entry.command).toBeUndefined();
        expect(m.enablement?.map(c=>c.type)).toEqual(['toggle-enabled']);
        expect(JSON.stringify(m.setup)).not.toMatch(/MCP|pair/i);
        expect(JSON.stringify(m.setup)).not.toContain('macOS');
      } else {
        expect(entry.description).toStartWith('Mac only:');
        expect(entry.command).toEqual(['npx','-y','@jugglework/handsfree','mcp']);
        expect(m.setup?.secondaryCta).toBe('Check macOS permissions');
        expect(m.enablement?.map(c=>c.type)).toEqual(['mcp-connected','permission-granted','permission-granted']);
      }
    }
  } finally {
    if(original)Object.defineProperty(globalThis,'window',original);else Reflect.deleteProperty(globalThis,'window');
  }
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const notePlan = {
  id: "plan-1", task: "填写并核对记录", app: "notepad" as const,
  steps: [{ op: "focus", label: "聚焦记事本" }, { op: "type", label: "输入：  你好\n第二行  " }, { op: "read", label: "回读全文" }],
};
type Pending = {
  control?: { task: string; text?: string }; preview?: string;
  plan?: Omit<typeof notePlan, "app"> & {
    app: string; dynamic?: boolean; resume?: boolean; segment?: number;
    composite?: boolean; maxWrites?: number;
    semantic?: boolean; targetId?: string; targetTitle?: string; targetApp?: string;
  };
  progress?: { totalSteps: number; verifiedSteps: number; currentOp: string };
  lastPlan?: Record<string, unknown>;
  running?: boolean;
};
async function withPending(pending: Pending, check: (view: TestRenderer.ReactTestRenderer, actions: object[]) => Promise<void>) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const actions: object[] = [];
  const windows = ["NOTEPAD", "CalculatorApp", "calculator", "jwControlFixture", "Notes", "CalculatorExtra", "JWChecklist", "JWChecklistExtra", "FakeJWChecklist", "JWChecklist.exe",
    "JWRequest", "JWRequestExtra", "FakeJWRequest", "JWRequest.exe", "mspaint"]
    .map((app, i) => ({ app, id: `w${i}`, title: `Window ${i}` }));
  let active = false;
  const desktop = {
    meta: { platform: "windows" },
    async invokeDesktop(_: string, request: { action: string }) {
      if (request.action === "list") return { paired: true, windows };
      if (request.action !== "status") actions.push(request);
      if (request.action === "approve-control" || request.action === "approve-plan") active = true;
      if (request.action === "revoke") active = false;
      return active ? { paired: true, active: {
        title: "Window 0", image: true, expires: Date.now() + 60000, task: pending.plan?.task ?? pending.control?.task, remainingActions: 7,
        planId: pending.plan?.id, running: pending.running, ...pending.progress,
      } } : { paired: true, code: "012345", ...pending };
    },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __JUGGLEWORK_ELECTRON__: desktop } });
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(<WindowsComputerUseConfig connected connecting={false} />); });
    await check(view, actions);
  } finally {
    await act(async () => view?.unmount());
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

const requestPlan = {
  id: "request-1", app: "request" as const, task: "核对工单", dynamic: true,
  steps: [{ op: "category", label: "类别：设备" }, { op: "urgency", label: "优先级：高" },
    { op: "tab", label: "切换到摘要" }, { op: "assert_summary", label: "核对摘要" }],
};

test("Read-only observation uses the existing window list and optional numbered screenshot grant", async () => {
  await withPending({}, async (view, actions) => {
    const ui = JSON.stringify(view.toJSON());
    for (const text of ["一次性只读", "精简 UIA 控件图", "标有控件编号的窗口图", "另外授权"]) expect(ui).toContain(text);
    await act(async () => view.root.findByType("select").props.onChange({ target: { value: "w4" } }));
    const [confirm, image] = view.root.findAllByType("input");
    expect(image.props.checked).toBe(false);
    await act(async () => image.props.onChange({ target: { checked: true } }));
    await act(async () => confirm.props.onChange({ target: { checked: true } }));
    await act(async () => view.root.findAllByType("button").find(b => b.children.includes(t("computer_use.grant")))!.props.onClick());
    expect(actions).toStrictEqual([{ action: "grant", id: "w4", image: true, code: "012345" }]);
  });
});

test("Semantic plan filters by exact app and title and approves the current list ID", async () => {
  const plan = { ...notePlan, app: "calculator" as const, semantic: true, targetTitle: "Window 2", targetId: "w1",
    steps: [{ op: "invoke", label: "按下数字 1" }] };
  await withPending({ plan }, async (view, actions) => {
    const ui = JSON.stringify(view.toJSON());
    for (const text of ["原窗口标题", "主进程", "复核窗口身份", "已批准的语义操作", "不按任意坐标", "重新观察", "新授权"]) expect(ui).toContain(text);
    expect(view.root.findAllByType("bdi").some(b => b.children.includes(plan.targetTitle))).toBe(true);
    const target = view.root.findByType("select");
    expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "w2"]);
    expect(target.props.value).toBe("");
    await act(async () => target.props.onChange({ target: { value: "w2" } }));
    const approve = view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!;
    expect(approve.props.disabled).toBe(true);
    await act(async () => view.root.findAllByType("input")[1].props.onChange({ target: { checked: true } }));
    await act(async () => approve.props.onClick());
    expect(actions).toStrictEqual([{ action: "approve-plan", id: "w2", planId: plan.id, code: "012345", image: false }]);
  });
  for (const targetTitle of [undefined, " ", "Window 0", "window 1", "Window 1 "]) {
    await withPending({ plan: { ...plan, targetTitle } }, async (view, actions) => {
      expect(view.root.findAllByType("option").map(o => o.props.value)).toEqual([""]);
      expect(view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!.props.disabled).toBe(true);
      expect(actions).toEqual([]);
    });
  }
});

const capabilityPlan = {
  id: "cap-1", app: "capability", semantic: true, targetApp: "Notes", targetTitle: "Window 4", targetId: "w0",
  task: "核验摘要", steps: [{ op: "inspect", label: "核验摘要控件" }],
};

test("Capability consent binds the exact window and exposes only approved progress tokens", async () => {
  for (const currentOp of ["inspect", "selectTab", "selectTab:私密内容"]) {
    const steps = currentOp === "inspect" ? capabilityPlan.steps : [{ op: "selectTab", label: "切换到摘要并核验" }];
    const progress = { totalSteps: 1, verifiedSteps: 0, currentOp };
    await withPending({ plan: { ...capabilityPlan, steps }, running: true, progress }, async (view, actions) => {
      const ui = JSON.stringify(view.toJSON());
      for (const hint of ["仅限本窗口", "仅核验给定控件", "单次切换已批准的标准选项卡并核验", "不按坐标点击", "不写入文字",
        "不自动重试", "截图默认关闭", "隐私", "会话历史"]) expect(ui).toContain(hint);
      const target = view.root.findByType("select");
      expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "w4"]);
      const [image, confirm] = view.root.findAllByType("input");
      expect(image.props.checked).toBe(false);
      await act(async () => target.props.onChange({ target: { value: "w4" } }));
      const approve = view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!;
      expect(approve.props.disabled).toBe(true);
      await act(async () => confirm.props.onChange({ target: { checked: true } }));
      expect(approve.props.disabled).toBe(false);
      await act(async () => approve.props.onClick());
      expect(actions).toStrictEqual([{ action: "approve-plan", id: "w4", planId: "cap-1", code: "012345", image: false }]);
      const status = view.root.findAllByType("p").map(p => p.children.join("")).join(" ");
      if (currentOp.includes(":")) expect(status).not.toContain("私密内容");
      else expect(status).toContain(`当前操作：${currentOp}`);
    });
  }
});

test("Capability actions preserve frozen labels and require independent approval for the exact plan", async () => {
  const checklist = [
    { op: "fill", label: `#4 填写「${"验收清单".repeat(8)}」` },
    { op: "toggle", label: "#1 标记：开" },
    { op: "select", label: "#3 选择「重要」" },
    { op: "invoke", label: "#2 触发「生成预览」" },
  ];
  const draft = [{ op: "choose", label: "#5 类别：软件" }, { op: "toggle", label: "#6 标记：关" }];
  for (const steps of [checklist, draft]) {
    const plan = { ...capabilityPlan, task: "核对表单", steps };
    await withPending({ plan }, async (view, actions) => {
      const ui = JSON.stringify(view.toJSON());
      for (const hint of ["独立批准", "操作分级", "重新观察", "跳过已满足", "效果未知时不重放", "不是指令",
        steps === checklist ? "触发按钮" : "修改表单"]) expect(ui).toContain(hint);
      expect(ui).not.toContain("不写入文字");
      expect(view.root.findByType("ol").findAllByType("bdi").map(b => b.children.join(""))).toEqual(steps.map(s => s.label));
      const approve = view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!;
      await act(async () => view.root.findByType("select").props.onChange({ target: { value: "w4" } }));
      expect(approve.props.disabled).toBe(true);
      expect(actions).toEqual([]);
      await act(async () => view.root.findAllByType("input")[1].props.onChange({ target: { checked: true } }));
      expect(approve.props.disabled).toBe(false);
      await act(async () => approve.props.onClick());
      expect(actions).toStrictEqual([{ action: "approve-plan", id: "w4", planId: plan.id, code: "012345", image: false }]);
    });
  }
});

const taskPlan = { ...capabilityPlan, composite: true, targetApp: "NOTEPAD", targetTitle: "Window 0", maxWrites: 1,
  steps: [{ op: "inspect", label: "#1 加粗：已开启，只核验" }, { op: "view", label: "#2  斜体：关闭 → 开启" }] };

test("Composite consent binds the ordered preview and write limit to one matching window", async () => {
  for (const [index, plan] of [[0, taskPlan], [0, { ...taskPlan, maxWrites: 0, steps: [taskPlan.steps[0]!] }],
    [14, { ...taskPlan, targetApp: "mspaint", targetTitle: "Window 14", maxWrites: 2,
      steps: [{ op: "view", label: "#2 选择铅笔" }, { op: "view", label: "#1 放大一级" }] }]] as const) {
    await withPending({ plan }, async (view, actions) => {
      const text = view.root.findAllByType("p").map(p => p.children.join("")).join(" ");
      for (const hint of [`最多写入 ${plan.maxWrites} 次`, "已冻结", "只核验", "前台", "不回滚", "不重放", "整体验证"]) expect(text).toContain(hint);
      expect(text).not.toContain("仅授权本段");
      expect(view.root.findAllByType("li").map(li => li.findByType("bdi").children.join(""))).toEqual(plan.steps.map(s => s.label));
      const target = view.root.findByType("select"), id = `w${index}`;
      expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", id]);
      await act(async () => target.props.onChange({ target: { value: id } }));
      const approve = view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!;
      expect(approve.props.disabled).toBe(true);
      await act(async () => view.root.findAllByType("input")[1].props.onChange({ target: { checked: true } }));
      expect(approve.props.disabled).toBe(false);
      await act(async () => approve.props.onClick());
      expect(actions).toStrictEqual([{ action: "approve-plan", id, planId: plan.id, code: "012345", image: false }]);
    });
  }
});

test("Composite consent rejects invalid budgets, mixed modes, unsupported targets and unfrozen steps", async () => {
  for (const override of [...[undefined, -1, 0.5, NaN, 2].map(maxWrites => ({ maxWrites })),
    { segment: 1 }, { composite: false }, { semantic: false }, { targetApp: "Notes" }, { app: "notepad" },
    { steps: [{ op: "invoke", label: "按键" }] }, { steps: [{ op: "view", label: " " }] }]) {
    await withPending({ plan: { ...taskPlan, ...override } }, async (view, actions) => {
      expect(view.root.findAllByType("button").some(b => b.children.includes("允许执行一次计划"))).toBe(false);
      expect(actions).toEqual([]);
    });
  }
});

test("View consent freezes one change and independently approves only the current segment", async () => {
  for (const segment of [1, 4]) {
    const label = segment === 1 ? "#2 缩放：100% → 125%" : "#3 向上滚动一次";
    const plan = { ...capabilityPlan, id: `view-${segment}`, segment, steps: [{ op: "view", label }] };
    await withPending({ plan, running: true, progress: { totalSteps: 1, verifiedSteps: 0, currentOp: "view" } }, async (view, actions) => {
      const text = view.root.findAllByType("p").map(p => p.children.join("")).join(" ");
      for (const hint of [`第 ${segment} 段`, "不会自动继续", "全新的只读观察", "独立授权", "隐私", "已冻结", "效果未知时不重放"]) expect(text).toContain(hint);
      expect(view.root.findByType("ol").findByType("bdi").children).toEqual([label]);
      const target = view.root.findByType("select");
      expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "w4"]);
      await act(async () => target.props.onChange({ target: { value: "w4" } }));
      const approve = view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!;
      expect(approve.props.disabled).toBe(true);
      expect(actions).toEqual([]);
      await act(async () => view.root.findAllByType("input")[1].props.onChange({ target: { checked: true } }));
      expect(approve.props.disabled).toBe(false);
      await act(async () => approve.props.onClick());
      expect(actions).toStrictEqual([{ action: "approve-plan", id: "w4", planId: plan.id, code: "012345", image: false }]);
      expect(view.root.findAllByType("p").some(p => p.children.join("").includes("当前操作：view"))).toBe(true);
    });
  }
});

test("View rejects invalid segments, ambiguous steps and non-capability plans", async () => {
  const step = { op: "view", label: "#2 向上滚动一次" };
  const plan = { ...capabilityPlan, segment: 2, steps: [step] };
  for (const override of [
    ...[undefined, 0, -1, 1.5, 5, NaN].map(segment => ({ segment })),
    { steps: [step, step] }, { steps: [step, ...capabilityPlan.steps] }, { steps: [{ op: "invoke", label: "按键" }, step] },
    { steps: [{ ...step, label: " " }] }, { semantic: false }, { app: "calculator", segment: undefined, targetTitle: "Window 1" },
  ]) {
    await withPending({ plan: { ...plan, ...override } }, async (view, actions) => {
      expect(view.root.findAllByType("button").some(b => b.children.includes("允许执行一次计划"))).toBe(false);
      expect(actions).toEqual([]);
    });
  }
});

test("Capability rejects missing, blank or mismatched identities and forged categories or steps", async () => {
  const tab = { op: "selectTab", label: "切换" };
  const fill = { op: "fill", label: "填写验收清单" };
  for (const override of [
    { steps: [fill, tab] }, { steps: [fill, { op: "submit", label: "提交" }] }, { steps: Array(5).fill(fill) },
    { steps: [{ op: "invoke", label: " " }] }, { steps: [fill], semantic: false },
    ...[undefined, " ", "notes", "Notes ", "NOTEPAD", ".*"].map(targetApp => ({ targetApp })),
    ...[undefined, " ", "window 4", "Window 4 ", "Window 0"].map(targetTitle => ({ targetTitle })),
    { semantic: false }, { semantic: undefined }, { app: "capabilityExtra" }, { app: "constructor" },
    { app: "notepad", targetTitle: "Window 0" }, { resume: true }, { steps: [tab, tab] }, { steps: notePlan.steps },
  ]) {
    await withPending({ plan: { ...capabilityPlan, ...override } }, async (view, actions) => {
      expect(view.root.findAllByType("option").filter(o => o.props.value)).toHaveLength(0);
      expect(view.root.findAllByType("button").some(b => b.children.includes("允许执行一次计划") && !b.props.disabled)).toBe(false);
      expect(actions).toEqual([]);
    });
  }
});

test("Semantic failures give safe guidance without replaying actions", async () => {
  for (const [reason, hint] of Object.entries({
    CAPABILITY_DENIED: "不允许此操作", TARGET_CHANGED: "目标已变化", SELECTION_UNVERIFIED: "无法确认选项卡", UNSAFE_TARGET: "目标不安全",
    MAP_CHANGED: "控件图已变化", MAP_EXPIRED: "控件图已过期", SENSITIVE_TARGET: "敏感内容", AMBIGUOUS_TARGET: "无法唯一确定",
    WINDOW_CHANGED: "窗口已变化", CONTROL_CHANGED: "控件已变化", POSITION_CHANGED: "位置已变化", UNKNOWN_EFFECT: "无法确认操作结果",
  })) {
    await withPending({ lastPlan: { ok: false, verified: 0, total: 1, reason } }, async (view, actions) => {
      const ui = JSON.stringify(view.toJSON());
      for (const text of [reason, hint, "请勿重复动作", "重新观察", "新授权"]) expect(ui).toContain(text);
      expect(actions).toEqual([]);
    });
  }
});

test("Conditional request grants only JWRequest with the exact reviewed plan ID", async () => {
  await withPending({ plan: requestPlan }, async (view, actions) => {
    const target = view.root.findByType("select");
    expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "w10"]);
    const ui = JSON.stringify(view.toJSON());
    for (const text of ["JWRequest.exe", "本地工单草稿", "类别下拉", "优先级单选", "摘要页", "不保存", "不提交",
      "条件步骤", "执行前后", "只跳过已满足的操作", "不添加步骤"]) expect(ui).toContain(text);
    expect(view.root.findAllByType("li").map(li => li.findByType("bdi").children.join(""))).toEqual(requestPlan.steps.map(s => s.label));
    const approve = view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!;
    await act(async () => target.props.onChange({ target: { value: "w10" } }));
    expect(approve.props.disabled).toBe(true);
    await act(async () => view.root.findAllByType("input")[1].props.onChange({ target: { checked: true } }));
    expect(approve.props.disabled).toBe(false);
    await act(async () => approve.props.onClick());
    expect(actions).toStrictEqual([{ action: "approve-plan", id: "w10", planId: requestPlan.id, code: "012345", image: false }]);
  });
});

test("Paused Notepad requires fresh approval for the remaining steps without replaying prior text", async () => {
  const plan = { ...notePlan, id: "resume-2", resume: true, steps: [{ op: "assert_position", label: "核对光标" }, { op: "keypress", label: "移到行首" }] };
  const lastPlan = { ok: false, paused: true, verified: 2, total: 4, report: notePlan.steps };
  await withPending({ plan, lastPlan }, async (view, actions) => {
    const ui = JSON.stringify(view.toJSON());
    for (const text of ["已暂停", "重新配对", "不重放", "续接", "剩余步骤", "旧授权已失效", "正文或光标位置", "不重复输入"]) expect(ui).toContain(text);
    expect(ui).not.toContain("你好");
    expect(ui).not.toContain("失败后不重试");
    expect(view.root.findAllByType("li").map(li => li.findByType("bdi").children.join(""))).toEqual(["核对光标", "移到行首"]);
    const target = view.root.findByType("select");
    expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "w0"]);
    expect(actions).toEqual([]);
    await act(async () => target.props.onChange({ target: { value: "w0" } }));
    const approve = view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!;
    expect(approve.props.disabled).toBe(true);
    await act(async () => view.root.findAllByType("input")[1].props.onChange({ target: { checked: true } }));
    await act(async () => approve.props.onClick());
    expect(actions).toStrictEqual([{ action: "approve-plan", id: "w0", planId: plan.id, code: "012345", image: false }]);
  });
});

test("Non-Notepad resume requests can only be cancelled", async () => {
  for (const app of ["request", "calculator", "checklist"] as const) {
    await withPending({ plan: { ...notePlan, app, resume: true } }, async (view, actions) => {
      expect(view.root.findAllByType("select")).toHaveLength(0);
      expect(view.root.findAllByType("button").some(b => b.children.includes("允许执行一次计划"))).toBe(false);
      await act(async () => view.root.findAllByType("button").find(b => b.children.includes("取消"))!.props.onClick());
      expect(actions).toEqual([{ action: "revoke" }]);
    });
  }
});

test("Active plans show only known request and position operation tokens", async () => {
  for (const currentOp of ["category", "urgency", "tab", "assert_summary", "assert_position", "tab:私密内容"]) {
    const note = currentOp === "assert_position";
    const progress = { totalSteps: 4, verifiedSteps: 1, currentOp };
    await withPending({ plan: note ? notePlan : requestPlan, running: true, progress }, async view => {
      await act(async () => view.root.findByType("select").props.onChange({ target: { value: note ? "w0" : "w10" } }));
      await act(async () => view.root.findAllByType("input")[1].props.onChange({ target: { checked: true } }));
      await act(async () => view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!.props.onClick());
      const status = view.root.findAllByType("p").map(p => p.children.join("")).join(" ");
      if (currentOp.includes(":")) expect(status).not.toContain("私密内容");
      else expect(status).toContain(`当前操作：${currentOp}`);
    });
  }
});

test("Checklist grants only JWChecklist by plan ID after a complete read-only preview", async () => {
  const plan = { id: "list-1", app: "checklist" as const, task: "核对清单", steps: [
    { op: "focus", label: "聚焦清单" }, { op: "add", label: "添加：  测试条目  " }, { op: "check", label: "勾选第一项" },
  ] };
  const progress = { totalSteps: 3, verifiedSteps: 1, currentOp: "add" };
  await withPending({ plan, running: true, progress }, async (view, actions) => {
    const target = view.root.findByType("select");
    expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "w6"]);
    const ui = JSON.stringify(view.toJSON());
    for (const text of ["本地清单预览", "自行打开", "JWChecklist.exe", "不保存", "不联网", "不可替换", plan.task]) expect(ui).toContain(text);
    expect(view.root.findAllByType("li").map(li => li.findByType("bdi").children.join(""))).toEqual(plan.steps.map(s => s.label));
    expect(view.root.findAllByType("textarea")).toHaveLength(0);
    expect(view.root.findAllByType("input").map(i => i.props.type)).toEqual(["checkbox", "checkbox"]);
    const approve = () => view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!;
    await act(async () => target.props.onChange({ target: { value: "w6" } }));
    expect(approve().props.disabled).toBe(true);
    await act(async () => view.root.findAllByType("input")[1].props.onChange({ target: { checked: true } }));
    expect(approve().props.disabled).toBe(false);
    await act(async () => approve().props.onClick());
    expect(actions).toStrictEqual([{ action: "approve-plan", id: "w6", planId: plan.id, code: "012345", image: false }]);
    const status = view.root.findAllByType("p").map(p => p.children.join("")).join(" ");
    expect(status).toContain("已验证 1/3 步");
    expect(status).toContain("当前操作：add");
    expect(JSON.stringify(view.toJSON())).not.toContain("测试条目");
  });
});

test("Workspace plan results show verified counts and safe failure details without a retry or user text", async () => {
  const secret = "私密条目";
  for (const lastPlan of [
    { ok: true, verified: 3, total: 3 },
    { ok: false, verified: 1, total: 3, failedStep: 2, phase: "verify", reason: "READBACK_FAILED", mayHaveExecuted: true },
    { ok: false, verified: 0, total: 3, phase: secret, reason: `FAILED: ${secret}` },
  ]) {
    await withPending({ lastPlan: { ...lastPlan, task: secret, text: secret, report: [{ label: secret }] } }, async (view, actions) => {
      const ui = JSON.stringify(view.toJSON());
      expect(ui).not.toContain(secret);
      expect(ui).toContain("本次工作区最近计划结果");
      expect(ui).toContain(lastPlan.ok ? "成功" : "失败后不重试");
      const details = view.root.findAllByType("p").map(p => p.children.join("")).join(" ");
      expect(details).toContain(`已验证 ${lastPlan.verified}/3 步`);
      if (lastPlan.mayHaveExecuted) {
        for (const text of ["第 2 步", "verify", "READBACK_FAILED", "可能已执行"]) expect(details).toContain(text);
      } else expect(details).not.toContain("可能已执行");
      expect(view.root.findAllByType("button").some(b => b.children.join("").includes("重试"))).toBe(false);
      expect(actions).toEqual([]);
    });
  }
});

test("Windows plan shows the complete ordered preview and grants only the selected Notepad window", async () => {
  await withPending({ plan: notePlan, running: true }, async (view, actions) => {
    const button = (label: string) => view.root.findAllByType("button").find(b => b.children.includes(label))!;
    const approve = () => button("允许执行一次计划");
    const target = view.root.findByType("select");
    const [image, confirm] = view.root.findAllByType("input");
    expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "w0"]);
    expect(target.props.value).toBe("");
    expect(image.props.checked).toBe(false);
    expect(confirm.props.disabled).toBe(true);
    expect(view.root.findByType("ol").findAllByType("li").map(li => li.findByType("bdi").children.join(""))).toEqual(notePlan.steps.map(s => s.label));
    expect(view.root.findAllByType("textarea")).toHaveLength(0);
    const ui = JSON.stringify(view.toJSON());
    for (const text of [notePlan.task, "012345", "180 秒", "有效期内完成", "45 秒", "不自动重试", "Ctrl+Alt+F12", "不会撤销已执行的输入"]) expect(ui).toContain(text);
    for (const label of [t("computer_use.grant"), "允许连续控制", "允许输入一次", "允许一次输入、回读和截图"]) expect(button(label)).toBeUndefined();
    await act(async () => target.props.onChange({ target: { value: "w0" } }));
    expect(approve().props.disabled).toBe(true);
    const verify = () => act(async () => confirm.props.onChange({ target: { checked: true } }));
    await verify();
    await act(async () => image.props.onChange({ target: { checked: true } }));
    expect(approve().props.disabled).toBe(true);
    await verify();
    expect(approve().props.disabled).toBe(false);
    await act(async () => approve().props.onClick());
    expect(actions).toStrictEqual([{ action: "approve-plan", id: "w0", planId: notePlan.id, code: "012345", image: true }]);
    const status = JSON.stringify(view.toJSON());
    for (const text of [notePlan.id, notePlan.task, "执行中"]) expect(status).toContain(text);
    expect(status).not.toContain("连续控制");
    expect(view.root.findAllByType("p").some(p => p.children.join("").includes("剩余 7 次动作"))).toBe(true);
    await act(async () => button(t("computer_use.revoke")).props.onClick());
    expect(actions[1]).toEqual({ action: "revoke" });
    expect(approve().props.disabled).toBe(true);
  });
});

test("Calculator shows the backend-expanded division presses and expected displays in order", async () => {
  const labels = ["按 7，核对显示 7", "按 2，核对显示 72", "按 /，核对显示 72", "按 8，核对显示 8", "按 =，核对显示 9"];
  const plan = { id: "calc-72", app: "calculator", task: "计算 72/8", steps: labels.map(label => ({ op: "invoke", label })) };
  await withPending({ plan }, async (view, actions) => {
    expect(JSON.stringify(view.toJSON())).toContain("整数结果");
    expect(view.root.findByType("ol").findAllByType("bdi").map(b => b.children.join(""))).toEqual(labels);
    expect(actions).toEqual([]);
  });
});

test("Windows calculator plan resets confirmation and screenshot choice on target change", async () => {
  const plan = { id: "calc-1", app: "calculator" as const, task: "计算", steps: [{ op: "calculate", label: "计算 1+2" }] };
  await withPending({ plan, running: false }, async (view, actions) => {
    const target = view.root.findByType("select");
    expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "w1", "w2"]);
    const [image, confirm] = view.root.findAllByType("input");
    await act(async () => target.props.onChange({ target: { value: "w1" } }));
    await act(async () => image.props.onChange({ target: { checked: true } }));
    await act(async () => confirm.props.onChange({ target: { checked: true } }));
    await act(async () => target.props.onChange({ target: { value: "w2" } }));
    expect(image.props.checked).toBe(false);
    expect(confirm.props.checked).toBe(false);
    await act(async () => confirm.props.onChange({ target: { checked: true } }));
    await act(async () => view.root.findAllByType("button").find(b => b.children.includes("允许执行一次计划"))!.props.onClick());
    expect(actions).toStrictEqual([{ action: "approve-plan", id: "w2", planId: plan.id, code: "012345", image: false }]);
    expect(JSON.stringify(view.toJSON())).toContain("等待启动");
  });
});

test("Windows plan cancellation revokes; conflicting requests offer no grant", async () => {
  for (const other of [{}, { preview: "正文" }, { control: { task: "控制" } }]) {
    await withPending({ plan: notePlan, ...other }, async (view, actions) => {
      if (Object.keys(other).length) {
        expect(view.root.findAllByType("select")).toHaveLength(0);
        expect(view.root.findAllByType("input")).toHaveLength(0);
      }
      await act(async () => view.root.findAllByType("button").find(b => b.children.includes("取消"))!.props.onClick());
      expect(actions).toEqual([{ action: "revoke" }]);
    });
  }
});

test("Windows control requires an eligible target and fresh consent for the exact grant", async () => {
  const control = { task: "填写测试内容", text: "  你好  " };
  await withPending({ control }, async (view, actions) => {
    const button = (label: string) => view.root.findAllByType("button").find(b => b.children.includes(label));
    const approve = () => button("允许连续控制")!;
    const [target, duration] = view.root.findAllByType("select");
    const [image, confirm] = view.root.findAllByType("input");
    expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "w0", "w1", "w2", "w3"]);
    expect(duration.findAllByType("option").map(o => o.props.value)).toEqual([60, 120, 180]);
    expect(target.props.value).toBe("");
    expect(duration.props.value).toBe(180);
    expect(image.props.checked).toBe(false);
    expect(confirm.props.checked).toBe(false);
    expect(confirm.props.disabled).toBe(true);
    expect(approve().props.disabled).toBe(true);
    expect(view.root.findByType("pre").children).toEqual([control.text]);
    expect(JSON.stringify(view.toJSON())).toContain(control.task);
    expect(JSON.stringify(view.toJSON())).toContain("Ctrl+Alt+F12");
    expect(button(t("computer_use.grant"))).toBeUndefined();
    expect(button("允许输入一次")).toBeUndefined();
    expect(button("允许一次输入、回读和截图")).toBeUndefined();
    const verify = () => act(async () => confirm.props.onChange({ target: { checked: true } }));
    await act(async () => target.props.onChange({ target: { value: "w0" } }));
    expect(approve().props.disabled).toBe(true);
    await verify();
    await act(async () => duration.props.onChange({ target: { value: "120" } }));
    expect(approve().props.disabled).toBe(true);
    await verify();
    await act(async () => image.props.onChange({ target: { checked: true } }));
    expect(approve().props.disabled).toBe(true);
    await verify();
    expect(approve().props.disabled).toBe(false);
    await act(async () => approve().props.onClick());
    expect(actions).toEqual([{ action: "approve-control", id: "w0", code: "012345", seconds: 120, image: true, ...control }]);
    expect(view.root.findAllByType("bdi").some(b => b.children.includes(control.task))).toBe(true);
    expect(view.root.findAllByType("p").some(p => p.children.join("").includes("剩余 7 次动作"))).toBe(true);
    await act(async () => button(t("computer_use.revoke"))!.props.onClick());
    expect(actions[1]).toEqual({ action: "revoke" });
    expect(approve().props.disabled).toBe(true);
  });
});

test("Windows control omits unapproved text and resets consent when switching targets", async () => {
  await withPending({ control: { task: "计算" } }, async (view, actions) => {
    const [target] = view.root.findAllByType("select");
    const [image, confirm] = view.root.findAllByType("input");
    await act(async () => target.props.onChange({ target: { value: "w0" } }));
    await act(async () => image.props.onChange({ target: { checked: true } }));
    await act(async () => confirm.props.onChange({ target: { checked: true } }));
    await act(async () => target.props.onChange({ target: { value: "w1" } }));
    expect(image.props.checked).toBe(false);
    expect(confirm.props.checked).toBe(false);
    await act(async () => confirm.props.onChange({ target: { checked: true } }));
    await act(async () => view.root.findAllByType("button").find(b => b.children.includes("允许连续控制"))!.props.onClick());
    expect(actions).toStrictEqual([{ action: "approve-control", id: "w1", code: "012345", seconds: 180, image: false, task: "计算" }]);
  });
});

test("Windows control cancellation, conflicting previews and Notepad text consent stay isolated", async () => {
  const control = { task: "检查窗口" };
  for (const preview of [undefined, "冲突"]) {
    await withPending({ control, preview }, async (view, actions) => {
      const buttons = view.root.findAllByType("button");
      if (preview) expect(view.root.findAllByType("select")).toHaveLength(0);
      await act(async () => buttons.find(b => b.children.includes("取消"))!.props.onClick());
      expect(actions).toEqual([{ action: "revoke" }]);
    });
  }
  await withPending({ preview: "记事本正文" }, async (view, actions) => {
    const target = view.root.findByType("select");
    expect(target.findAllByType("option").map(o => o.props.value)).toEqual(["", "new", "w0"]);
    expect(JSON.stringify(view.toJSON())).not.toContain("连续控制");
    await act(async () => target.props.onChange({ target: { value: "new" } }));
    await act(async () => view.root.findAllByType("input")[1].props.onChange({ target: { checked: true } }));
    await act(async () => view.root.findAllByType("button").find(b => b.children.includes("允许输入一次"))!.props.onClick());
    expect(actions).toEqual([{ action: "approve-text", id: "new", code: "012345", image: false, preview: "记事本正文" }]);
  });
});

test("Windows requires window selection and code verification, grants text once and supports revoke", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const requests: { action: string }[] = [];
  let active = false;
  const desktop = {
    meta: { platform: "windows" },
    async invokeDesktop(name: string, request: { action: string }) {
      expect(name).toBe("windowsComputerUse");
      requests.push(request);
      if (request.action === "grant") active = true;
      if (request.action === "revoke") active = false;
      return {
        paired: true, code: "012345",
        windows: request.action === "list" ? [{ id: "win42", app: "Notes", title: "Draft" }] : undefined,
        active: active ? { title: "Draft", image: false, expires: Date.now() + 60000 } : undefined,
      };
    },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __JUGGLEWORK_ELECTRON__: desktop } });
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(<WindowsComputerUseConfig connected connecting={false} />); });
    const button = (text: string) => view.root.findAllByType("button").find(b => b.children.includes(text))!;
    const grant = () => button(t("computer_use.grant"));
    expect(grant().props.disabled).toBe(true);
    await act(async () => view.root.findByType("select").props.onChange({ target: { value: "win42" } }));
    expect(grant().props.disabled).toBe(true);
    await act(async () => view.root.findAllByType("input")[0].props.onChange({ target: { checked: true } }));
    expect(grant().props.disabled).toBe(false);
    await act(async () => grant().props.onClick());
    expect(requests).toContainEqual({ action: "grant", id: "win42", image: false, code: "012345" });
    await act(async () => button(t("computer_use.revoke")).props.onClick());
    expect(requests).toContainEqual({ action: "revoke" });
    expect(grant().props.disabled).toBe(true);
  } finally {
    await act(async () => view?.unmount());
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
