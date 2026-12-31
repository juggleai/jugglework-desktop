import { modelLabel, WorkflowModel } from "./model";
import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Clock3,
  Cpu,
  FileDown,
  FlaskConical,
  Maximize,
  Info,
  Minus,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { connectSteps, ordered, type Step, type Workflow, type Draft, type Model } from "@jugglework/types/workflows";
import { MaterialBox } from "./materials";
import type { API, Catalog } from "./client";
import { Field, Modal, Tile, labels } from "./controls";

type Props = {
  api: API;
  adding: (busy: boolean) => void;
  w: Workflow;
  selectedId?: string;
  pick: (id: string) => void;
  resources: Catalog;
  save: (change: Partial<Draft>) => void;
  chooseModel: (id: string, m?: Model) => void;
  open: (name: string, id?: string) => void;
  selection: string[];
  select: (v: string[]) => void;
  scope: boolean;
  setScope: (s: boolean) => void;
};
const nodeId = () => "n" + crypto.randomUUID().slice(0, 10);
const out = (n: Step) =>
  n.kind === "agent"
    ? n.rules.outputName
    : n.kind === "readPR"
      ? n.rules.platform + " 合并记录"
      : n.kind === "readFile"
        ? "文件正文"
        : n.kind === "start"
          ? "本次输入（可选）"
          : n.kind === "review"
            ? "已确认正文"
            : "已核对正文";
/** 编排画布。以连线确定执行顺序，所有编辑均保留为草稿。 */
export function Editor({
  api,
  adding,
  w,
  selectedId,
  pick,
  resources,
  save,
  chooseModel,
  open,
  selection,
  select,
  scope,
  setScope,
}: Props) {
  const d = w.definition,
    b = w.binding,
    nodes = ordered(d);
  const id = selectedId ?? nodes.find((x) => x.kind === "agent")?.id ?? nodes[0]?.id;
  const [scale, zoom] = useState(1),
    [insert, slot] = useState(-1),
    [modal, show] = useState("");
  const effective = w.models[id] ?? b.defaultModel ?? resources.defaultModel;
  const selectedModel = modelLabel(effective, resources);
  const [model, setModel] = useState<Model>();
  const graph = useRef<HTMLDivElement>(null);
  const [box, rect] = useState<{ x: number; y: number; right: number; bottom: number }>();
  const n = nodes.find((x) => x.id === id),
    index = nodes.findIndex((x) => x.id === id);
  useEffect(() => {
    const add = graph.current?.querySelector<HTMLButtonElement>(".firstAgent");
    if (add && !selectedId) add.focus();
    else graph.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }, [id]);
  const change = (all: Step[]) => save({ definition: { ...d, nodes: all, edges: connectSteps(all) } });
  const edit = (updated: Step) =>
    save({ definition: { ...d, nodes: d.nodes.map((x) => (x.id === updated.id ? updated : x)) } });
  const move = (from: number, to: number) => {
    if (nodes[from]?.kind !== "agent" || nodes[to]?.kind !== "agent") return;
    const list = nodes.slice();
    list.splice(to, 0, ...list.splice(from, 1));
    change(list);
  };
  const dual = nodes.some((x) => x.kind === "readPR");
  const region = nodes.filter((x) => selection.includes(x.id));
  const missing = region.length
    ? nodes.slice(nodes.indexOf(region[0]), nodes.indexOf(region.at(-1)!) + 1).filter((x) => !selection.includes(x.id))
    : [];
  if (region.some((x) => x.kind === "readPR"))
    for (const a of [...nodes.filter((x) => x.kind === "readPR"), nodes.find((x) => x.kind === "agent")])
      if (a && !region.includes(a) && !missing.includes(a)) missing.push(a);
  const rows: Step[][] = [];
  for (const x of nodes)
    if (x.kind === "readPR" && rows.at(-1)?.[0].kind === "readPR") rows.at(-1)!.push(x);
    else rows.push([x]);
  function add(kind: Step["kind"]) {
    const list = nodes.slice();
    const common = { id: nodeId(), name: labels[kind] };
    const extra: Step[] =
      kind === "readPR"
        ? [
            {
              id: nodeId(),
              kind: "readPR",
              name: "读取 Android 合并记录",
              rules: { platform: "android", mergedOnly: true },
            },
            { id: nodeId(), kind: "readPR", name: "读取 iOS 合并记录", rules: { platform: "ios", mergedOnly: true } },
          ]
        : kind === "readFile"
          ? [{ ...common, kind, rules: { format: "markdown" } }]
          : kind === "review"
            ? [{ ...common, kind, rules: { expiresHours: 24 } }]
            : kind === "check"
              ? [{ ...common, kind, rules: { match: "platformAndSource" } }]
              : [
                  {
                    ...common,
                    kind: "agent",
                    prompt: "根据输入材料整理要点，保留原始信息。",
                    rules: {
                      output: dual ? "release" : "text",
                      outputName: "处理结果",
                      timeoutSeconds: 300,
                      formatRetries: 1,
                    },
                  },
                ];
    list.splice(insert, 0, ...extra);
    change(
      list.map((x) =>
        kind === "readPR" && x.kind === "agent" ? { ...x, rules: { ...x.rules, output: "release" } } : x,
      ),
    );
    pick(extra[0].id);
    slot(-1);
  }
  function remove() {
    if (!n) return;
    const list = nodes.filter((x) => x.id !== id && (n.kind !== "readPR" || !["readPR", "check"].includes(x.kind)));
    change(
      list.map((x) =>
        n.kind === "readPR" && x.kind === "agent" ? { ...x, rules: { ...x.rules, output: "text" } } : x,
      ),
    );
    pick(list[0].id);
    show("");
  }
  const toggle = (s: Step) => {
    if (["start", "end"].includes(s.kind)) return;
    setScope(true);
    select(selection.includes(s.id) ? selection.filter((i) => i !== s.id) : [...selection, s.id]);
  };
  const canRetryFormat = !b.toolMode || b.toolMode === "off";
  const prev = nodes.filter((a) => d.edges.some((e) => e.to === id && e.from === a.id));
  const needsAgent = !nodes.some((n) => n.kind === "agent");
  function optionsAt(at: number) {
    const before = nodes.slice(0, at);
    const after = nodes[at];
    return (["readFile", "readPR", "agent", "check", "review"] as const).filter((kind) => {
      switch (kind) {
        case "readFile":
        case "readPR":
          return at === 1 && !nodes.some((n) => n.kind.startsWith("read"));
        case "agent":
          return !after.kind.startsWith("read") && !before.some((n) => n.kind === "review" || n.kind === "check");
        case "review":
          return !needsAgent && after.kind === "end" && !nodes.some((n) => n.kind === "review");
        case "check":
          return (
            dual && !needsAgent && ["review", "end"].includes(after.kind) && !nodes.some((n) => n.kind === "check")
          );
      }
    });
  }
  function wire(j: number) {
    const at = nodes.indexOf(rows[j][0]);
    const options = optionsAt(at);
    const firstAgent = needsAgent && options.includes("agent");
    const label = firstAgent ? "添加 AI 处理步骤" : options.length ? "插入步骤" : "查看传递内容";
    const split = rows[j].length === 2,
      merge = rows[j - 1].length === 2;
    return (
      <div className="wire">
        <svg width="320" height="62" viewBox="0 0 320 62" fill="none" stroke="var(--slate-9)" strokeWidth="1.5">
          <path
            d={
              split
                ? "M160 0V20 Q160 31 149 31H36 Q24 31 24 43V60 M160 20 Q160 31 171 31H284 Q296 31 296 43V60"
                : merge
                  ? "M24 0V19 Q24 31 36 31H148 Q160 31 160 43V60 M296 0V19 Q296 31 284 31H172 Q160 31 160 43"
                  : "M160 0V60"
            }
          />
          {(split ? [24, 296] : [160]).map((x) => (
            <path key={x} d={"M" + (x - 4) + " 55l4 5 4 -5"} />
          ))}
        </svg>
        <button
          disabled={scope}
          title={label}
          className={firstAgent ? "firstAgent" : undefined}
          aria-label={"第 " + j + " 处" + label}
          onClick={() => slot(at)}
        >
          {options.length ? <Plus size={14} /> : <Info size={14} />}
          {firstAgent && label}
        </button>
      </div>
    );
  }
  return (
    <div className="split">
      <div className="stage">
        <div
          className="canvas"
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("button")) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            rect({ x: e.clientX, y: e.clientY, right: e.clientX, bottom: e.clientY });
          }}
          onPointerMove={(e) => {
            if (box) rect({ ...box, right: e.clientX, bottom: e.clientY });
          }}
          onPointerUp={(e) => {
            if (box && Math.hypot(box.right - box.x, box.bottom - box.y) > 8) {
              const ids = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-select]"))
                .filter((el) => {
                  const r = el.getBoundingClientRect();
                  return (
                    r.left <= Math.max(box.right, box.x) &&
                    r.right >= Math.min(box.x, box.right) &&
                    r.top <= Math.max(box.y, box.bottom) &&
                    r.bottom >= Math.min(box.y, box.bottom)
                  );
                })
                .map((x) => x.dataset.select!);
              if (ids.length) {
                select(ids);
                setScope(true);
              }
            }
            rect(undefined);
          }}
          onPointerCancel={() => rect(undefined)}
        >
          {box && (
            <div
              style={{
                position: "fixed",
                pointerEvents: "none",
                zIndex: 3,
                background: "var(--blue-a3)",
                border: "1px solid var(--blue-9)",
                left: Math.min(box.x, box.right),
                top: Math.min(box.y, box.bottom),
                width: Math.abs(box.x - box.right),
                height: Math.abs(box.y - box.bottom),
              }}
            />
          )}
          <div ref={graph} className="graph" style={{ zoom: scale }}>
            {rows.map((row, j) => (
              <div className="rowGroup" key={row[0].id}>
                {j > 0 && wire(j)}
                <div className={row.length === 2 ? "pair" : ""}>
                  {row.map((x) => (
                    <button
                      key={x.id}
                      className={
                        "node " + (scope ? (selection.includes(x.id) ? "multi" : "") : id === x.id ? "selected" : "")
                      }
                      data-select={["start", "end"].includes(x.kind) ? undefined : x.id}
                      disabled={scope && (x.kind === "start" || x.kind === "end")}
                      aria-pressed={scope ? selection.includes(x.id) : x.id === id}
                      draggable={!scope && x.kind === "agent"}
                      onDragStart={(e) => e.dataTransfer.setData("text/plain", x.id)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) =>
                        move(
                          nodes.findIndex((s) => s.id === e.dataTransfer.getData("text/plain")),
                          nodes.indexOf(x),
                        )
                      }
                      onClick={(e) => (scope || e.shiftKey ? toggle(x) : pick(x.id))}
                    >
                      <div className="title">
                        <Tile kind={x.kind} />
                        <div className="grow">
                          <b className="cut" title={x.name}>
                            {x.name}
                          </b>
                          <small className="cut">
                            {x.kind === "start"
                              ? b.project
                                ? resources.projects.find((p) => p.id === b.project)?.name || "原项目不可用"
                                : b.file
                                  ? "读取本机文件"
                                  : "本次输入与任务要求"
                              : x.kind === "readPR"
                                ? b[x.rules.platform] || "待选择仓库"
                                : x.kind === "agent"
                                  ? (b.assistants?.[x.id] || "默认助手") +
                                    " · " +
                                    (b.isolated?.[x.id] ? "独立执行" : "共享对话") +
                                    (b.materials?.[x.id]?.length ? " · " + b.materials[x.id].length + " 个附件" : "")
                                  : x.kind === "end"
                                    ? b.folder || "本次运行目录 / outputs"
                                    : labels[x.kind]}
                          </small>
                        </div>
                        {x.kind === "start" && <Clock3 size={15} />}
                      </div>
                      {x.kind !== "start" && (
                        <div className="desc cut">
                          {x.kind === "end" ? (
                            <>
                              <FileDown size={14} />
                              {b.filename || "Markdown 文件"}
                            </>
                          ) : (
                            <>
                              <ArrowRight size={14} />
                              {out(x)}
                            </>
                          )}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="controls gap">
          <button className="icon" title="缩小" aria-label="缩小" onClick={() => zoom(Math.max(0.55, scale - 0.1))}>
            <Minus size={15} />
          </button>
          <button className="plain" title="恢复到 100%" onClick={() => zoom(1)}>
            {Math.round(scale * 100)}%
          </button>
          <button className="icon" title="放大" aria-label="放大" onClick={() => zoom(Math.min(1.4, scale + 0.1))}>
            <Plus size={15} />
          </button>
          <button
            className="icon"
            title="适应画布"
            aria-label="适应画布"
            onClick={() =>
              zoom(
                Math.min(
                  1,
                  graph.current!.parentElement!.clientHeight / graph.current!.scrollHeight,
                  graph.current!.parentElement!.clientWidth / (dual ? 544 : 306),
                ),
              )
            }
          >
            <Maximize size={15} />
          </button>
        </div>
      </div>
      {scope ? (
        <aside className="nodeSettings">
          <header>
            <h2 className="grow">已选择 {region.length} 个步骤</h2>
            <button className="icon" title="退出选择" aria-label="退出选择" onClick={() => setScope(false)}>
              <X size={16} />
            </button>
          </header>
          <div className="pad stack">
            <small>选择相连的步骤，至少包含一个 AI 处理步骤。并行读取需要一起选择。</small>
            {nodes
              .filter((x) => !["start", "end"].includes(x.kind))
              .map((x) => (
                <label key={x.id} className="check">
                  <input type="checkbox" checked={selection.includes(x.id)} onChange={() => toggle(x)} />
                  {x.name}
                </label>
              ))}
            {!!missing.length && (
              <button onClick={() => select([...selection, ...missing.map((x) => x.id)])}>
                补选 {missing.map((x) => x.name).join("、")}
              </button>
            )}
            <button className="plain" onClick={() => select([])}>
              清空选择
            </button>
            <button
              className="ai"
              disabled={!!missing.length || region.length < 2 || !region.some((x) => x.kind === "agent")}
              onClick={() => open("segment")}
            >
              AI 重新编排所选步骤
            </button>
          </div>
        </aside>
      ) : (
        n && (
          <aside key={id} className="nodeSettings">
            <header>
              <Tile kind={n.kind} />
              <h2 className="grow">{labels[n.kind]}</h2>
              <button className="icon" title="关闭设置" aria-label="关闭设置" onClick={() => pick("")}>
                <X size={18} />
              </button>
            </header>
            <div className="pad grow">
              <Field title="步骤名称">
                <input value={n.name} onChange={(e) => edit({ ...n, name: e.target.value })} />
              </Field>
              {prev.length > 0 && (
                <Field title="输入">
                  <span className="gap" style={{ flexWrap: "wrap" }}>
                    {prev.map((a) => (
                      <span className="chip" key={a.id}>
                        <ArrowRight size={13} />
                        {out(a)}
                      </span>
                    ))}
                  </span>
                </Field>
              )}
              {n.kind === "agent" ? (
                <>
                  <div className="field">
                    <strong>
                      <label htmlFor="taskText">任务要求</label>
                      <button className="rewriteBtn plain sm" onClick={() => open("rewrite", id)}>
                        <Sparkles size={14} />
                        AI 改写
                      </button>
                    </strong>
                    <MaterialBox
                      key={id + ":" + b.project}
                      api={api}
                      items={b.materials?.[id] ?? []}
                      busy={adding}
                      project={b.project}
                      isolated={b.isolated?.[id]}
                      capability={resources.inputs?.find(
                        (x) => x.modelID === effective?.modelID && x.providerID === effective?.providerID,
                      )}
                      change={(refs) => save({ binding: { ...b, materials: { ...b.materials, [id]: refs } } })}
                    >
                      <textarea
                        id="taskText"
                        rows={4}
                        value={n.prompt}
                        onChange={(e) => edit({ ...n, prompt: e.target.value })}
                      />
                    </MaterialBox>
                  </div>
                  <Field title="输出名称" hint="下一步会用这个名称引用结果。">
                    <input
                      value={n.rules.outputName}
                      onChange={(e) => edit({ ...n, rules: { ...n.rules, outputName: e.target.value } })}
                    />
                  </Field>
                  <details
                    className="advanced"
                    onToggle={(e) => {
                      if (e.currentTarget.open)
                        e.currentTarget.querySelector("summary")?.scrollIntoView({ block: "start" });
                    }}
                  >
                    <summary>
                      <ChevronRight size={15} />
                      <b>高级设置</b>
                      <span>
                        {b.isolated?.[id] ? "独立执行" : "共享对话"} · {w.models[id] ? "指定模型" : "跟随工作流"}
                      </span>
                    </summary>
                    <div className="advancedBody">
                      <fieldset>
                        <legend>对话上下文</legend>
                        <div className="timeChoice">
                          {([false, true] as const).map((alone) => (
                            <label key={String(alone)}>
                              <input
                                type="radio"
                                name="dialogMode"
                                checked={!!b.isolated?.[id] === alone}
                                onChange={() => {
                                  const isolated = { ...b.isolated };
                                  if (alone) isolated[id] = true;
                                  else delete isolated[id];
                                  save({
                                    binding: { ...b, isolated: Object.keys(isolated).length ? isolated : undefined },
                                  });
                                }}
                              />

                              {alone ? "独立执行" : "共享对话"}
                            </label>
                          ))}
                        </div>
                        <small>
                          {b.isolated?.[id]
                            ? "只读本步要求和输入，结果仍可供后续步骤使用。"
                            : "可参考本次运行中前面共享步骤的对话。"}
                        </small>
                      </fieldset>
                      <Field title="执行模型">
                        <button
                          className="modelBtn"
                          title={selectedModel.title}
                          onClick={() => {
                            setModel(w.models[id]);
                            show("model");
                          }}
                        >
                          <Cpu size={15} />
                          <span className="grow">
                            <span className="cut">{selectedModel.title}</span>
                            <small className="cut">
                              {w.models[id] ? "固定使用" : "跟随工作流"}
                              {selectedModel.detail && " · " + selectedModel.detail}
                            </small>
                          </span>
                          <ChevronRight size={14} />
                        </button>
                      </Field>

                      {(resources.agents.length > 0 || b.assistants?.[id]) && (
                        <Field title="助手">
                          <select
                            value={b.assistants?.[id] || ""}
                            onChange={(e) =>
                              save({ binding: { ...b, assistants: { ...b.assistants, [id]: e.target.value } } })
                            }
                          >
                            <option value="">默认助手</option>
                            {resources.agents.map((a) => (
                              <option key={a}>{a}</option>
                            ))}
                          </select>
                        </Field>
                      )}
                      <fieldset>
                        <legend>最长等待时间</legend>
                        <div className="timeChoice">
                          {([60, 300, 600] as const).map((t) => (
                            <label key={t}>
                              <input
                                type="radio"
                                name="timeoutChoice"
                                checked={n.rules.timeoutSeconds === t}
                                onChange={() => edit({ ...n, rules: { ...n.rules, timeoutSeconds: t } })}
                              />
                              {t / 60} 分钟
                            </label>
                          ))}
                        </div>
                        <small>等待授权不计时。超时后可在运行记录中重试。</small>
                      </fieldset>
                      {!canRetryFormat ? (
                        <small>格式不符时暂停，避免重复执行工具操作。</small>
                      ) : (
                        <fieldset>
                          <legend>输出格式不符时</legend>
                          <div className="timeChoice">
                            {([1, 0] as const).map((t) => (
                              <label key={t}>
                                <input
                                  type="radio"
                                  name="formatChoice"
                                  checked={n.rules.formatRetries === t}
                                  onChange={() => edit({ ...n, rules: { ...n.rules, formatRetries: t } })}
                                />
                                {t ? "让 AI 修正一次" : "直接暂停"}
                              </label>
                            ))}
                          </div>
                          <small>
                            {n.rules.formatRetries
                              ? "额外调用一次模型，仍不符合要求就暂停。"
                              : "保留已完成的步骤，等待你处理。"}
                          </small>
                        </fieldset>
                      )}
                      {(n.rules.timeoutSeconds !== 300 || (canRetryFormat && !n.rules.formatRetries)) && (
                        <button
                          className="plain sm"
                          onClick={() =>
                            edit({
                              ...n,
                              rules: {
                                ...n.rules,
                                timeoutSeconds: 300,
                                formatRetries: canRetryFormat ? 1 : n.rules.formatRetries,
                              },
                            })
                          }
                        >
                          <RotateCcw size={13} />
                          {canRetryFormat ? "恢复默认等待和修正方式" : "恢复默认等待时间"}
                        </button>
                      )}
                    </div>
                  </details>
                </>
              ) : n.kind === "start" ? (
                <div className="stack">
                  <button onClick={() => open("schedule")}>
                    <Clock3 size={15} />
                    触发方式
                  </button>
                  <button onClick={() => open("resources")}>运行设置</button>
                </div>
              ) : n.kind === "review" ? (
                <p>确认正文和保存位置后继续。等待 24 小时后自动过期。</p>
              ) : n.kind === "check" ? (
                <p>核对每一项的平台和原始 PR 来源，无法核实时暂停。</p>
              ) : (
                <div className="stack">
                  <p className="monoPath">
                    {n.kind === "readFile" ? b.file : n.kind === "end" ? b.folder || "本次运行目录 / outputs" : b[n.rules.platform]}
                  </p>
                  <button onClick={() => open("resources")}>
                    {n.kind === "readFile" ? "选择文件" : n.kind === "end" ? "设置保存位置" : "设置仓库"}
                  </button>
                </div>
              )}
            </div>
            <footer>
              {!["start", "end"].includes(n.kind) && (
                <button className="icon" title="删除这一步" aria-label="删除这一步" onClick={() => show("delete")}>
                  <Trash2 size={16} />
                </button>
              )}
              {n.kind === "agent" &&
                [-1, 1].map(
                  (k) =>
                    nodes[index + k]?.kind === "agent" && (
                      <button
                        className="icon"
                        key={k}
                        title={k < 0 ? "上移一步" : "下移一步"}
                        aria-label={k < 0 ? "上移一步" : "下移一步"}
                        onClick={() => move(index, index + k)}
                      >
                        {k < 0 ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
                      </button>
                    ),
                )}
              <div className="grow" />
              <button onClick={() => open("step", id)}>
                <FlaskConical size={15} />
                测试这一步
              </button>
            </footer>
          </aside>
        )
      )}
      {insert > 0 && nodes[insert] && (
        <Modal title={optionsAt(insert).length ? "插入步骤" : "查看传递内容"} close={() => slot(-1)}>
          {nodes.slice(insert, nodes[insert]?.kind === "readPR" ? insert + 2 : insert + 1).map((next) => (
            <small key={next.id}>
              {nodes
                .filter((x) => d.edges.some((e) => e.from === x.id && e.to === next.id))
                .map((x) => x.name + "（" + out(x) + "）")
                .join("、") || nodes[insert - 1].name}{" "}
              → {next.name}
            </small>
          ))}
          {!optionsAt(insert).length && (
            <p>
              {nodes[insert]?.kind.startsWith("read")
                ? "读取材料必须紧接开始步骤。可在读取之后添加 AI 处理。"
                : "人工确认后直接保存。请在确认前添加处理步骤。"}
            </p>
          )}
          {optionsAt(insert).map((k) => (
            <button key={k} className="pick" onClick={() => add(k)}>
              <Tile kind={k} />
              <div>
                {k === "readPR" ? "并行读取两个仓库" : labels[k]}
                <small>
                  {
                    {
                      readPR: "两路都完成后再交给下一步。",
                      readFile: "读取指定的 Markdown 文件。",
                      agent: "整理、提取或改写上一步的内容。",
                      check: "核对平台和 PR 来源，错误时暂停。",
                      review: "等待人工确认正文和保存位置。",
                    }[k]
                  }
                </small>
              </div>
            </button>
          ))}
        </Modal>
      )}
      {modal === "delete" && (
        <Modal
          title="删除这一步？"
          close={() => show("")}
          actions={
            <button className="danger" onClick={remove}>
              删除
            </button>
          }
        >
          {n?.kind === "readPR" ? "将同时移除两路读取和来源核对。" : "删除后将连接前后步骤。可通过撤销恢复。"}
        </Modal>
      )}
      {modal === "model" && (
        <Modal
          title={"选择「" + n?.name + "」的模型"}
          close={() => show("")}
          actions={
            <button
              className="primary"
              onClick={() => {
                chooseModel(id, model);
                show("");
              }}
            >
              保存模型
            </button>
          }
        >
          <small>
            {w.active
              ? "保存后立即用于此步骤的新运行，包括本机定时运行。更换提供方需重新启用计划。"
              : "仅在这台电脑上使用。"}
          </small>
          <small>
            {b.isolated?.[id]
              ? "独立执行时只发送本步要求和输入。"
              : "共享对话时，此模型也会收到此前共享步骤的要求、材料和回答。"}
          </small>
          {w.active && !!w.active.binding.isolated?.[id] !== !!b.isolated?.[id] && (
            <small>
              当前启用版本仍为「{w.active.binding.isolated?.[id] ? "独立执行" : "共享对话"}
              」。对话设置在启用新版后生效。
            </small>
          )}
          <WorkflowModel
            node
            resources={resources}
            value={model}
            fallback={b.defaultModel ?? resources.defaultModel}
            onChange={setModel}
          />
        </Modal>
      )}
    </div>
  );
}
